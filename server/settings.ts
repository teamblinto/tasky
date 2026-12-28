// Settings mutations (Phase 9, feature-inventory Part B3): the workspace
// sections (General, Tasks, Departments, Work schedule, Sprints, Teams) and
// the caller's own settings (Profile, Notifications, Preferences) and UI
// choices. Each checks canEditSetting per key inside the transaction
// (security.md §5), validates as the prototype's save does (Work schedule,
// Sprint rules), writes an audit row for every workspace settings change
// (security.md §8.5) and emits {type,id,op} events published after commit.
// Input schemas: lib/settings.ts; who may save what: lib/settingsAccess.ts.
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import * as schema from "../db/schema.ts";
import { createId } from "../lib/ids.ts";
import {
  deptRemap,
  mergeTeamPhotos,
  SETTINGS_SCHEMAS,
  sprintRulesError,
  validateWorkSchedule,
  wsSettingsOf,
  type SettingsMutationName,
  type WsSettings,
} from "../lib/settings.ts";
import { canEditSetting, normalizeEmail, SECTION_OF } from "../lib/settingsAccess.ts";
import type { AppEvent, Route } from "./events.ts";
import { defineMutation, type MutationDef, type Tx } from "./mutation.ts";
import { HttpError, type MemberCtx } from "./policy.ts";

const forbidden = () => new HttpError(403, "forbidden");
const invalid = () => new HttpError(400, "invalid");
const ev = (type: AppEvent["type"], id: string, op: AppEvent["op"]): AppEvent => ({ type, id, op });

/** The workspace's settings row, locked for this transaction (one save at a time). */
async function loadSettings(tx: Tx, workspaceId: string): Promise<{ stored: Record<string, unknown>; settings: WsSettings }> {
  const [ws] = await tx.select({ settings: schema.workspaces.settings }).from(schema.workspaces).where(eq(schema.workspaces.id, workspaceId)).for("update");
  const stored = (ws?.settings ?? {}) as Record<string, unknown>;
  return { stored, settings: wsSettingsOf(stored) };
}

export async function audit(tx: Tx, ctx: MemberCtx, action: string, targetType: string, targetId: string, details: Record<string, unknown>) {
  await tx.insert(schema.auditLog).values({ id: createId(), workspaceId: ctx.workspaceId, actorId: ctx.userId, via: ctx.via, action, targetType, targetId, details });
}

/** Every key the caller sent must be theirs to change in `section` (canEditSetting); otherwise nothing is saved. */
function assertKeys(ctx: MemberCtx, section: string, input: Record<string, unknown>) {
  const keys = Object.keys(input);
  if (!keys.length || keys.some((k) => !canEditSetting(ctx.role, section, k))) throw forbidden();
}

/** A file id given as a logo, an avatar or a team photo must be a live file uploaded for exactly that. */
async function assertFile(tx: Tx, ctx: MemberCtx, id: string, ownerType: "logo" | "avatar" | "teamphoto", ownerId: string) {
  if (!id) return;
  const [f] = await tx
    .select({ id: schema.files.id })
    .from(schema.files)
    .where(and(eq(schema.files.id, id), eq(schema.files.workspaceId, ctx.workspaceId), eq(schema.files.ownerType, ownerType), eq(schema.files.ownerId, ownerId), isNull(schema.files.deletedAt)));
  if (!f) throw invalid();
}

/** The keys whose value changes, old and new (the audit row's details). */
function changes(before: Record<string, unknown>, patch: Record<string, unknown>) {
  return Object.fromEntries(Object.entries(patch).filter(([k, v]) => JSON.stringify(before[k]) !== JSON.stringify(v)).map(([k, v]) => [k, { from: before[k] ?? null, to: v }]));
}

/** Writes `patch` over the stored settings, audits it and tells the workspace. */
async function saveSection(tx: Tx, ctx: MemberCtx, emit: (e: AppEvent, to: Route) => void, name: string, before: WsSettings, patch: Record<string, unknown>) {
  await tx
    .update(schema.workspaces)
    .set({ settings: sql`${schema.workspaces.settings} || ${JSON.stringify(patch)}::jsonb` })
    .where(eq(schema.workspaces.id, ctx.workspaceId));
  await audit(tx, ctx, name, "workspace", ctx.workspaceId, { changes: changes(before as unknown as Record<string, unknown>, patch) });
  emit(ev("settings", ctx.workspaceId, "upd"), "workspace");
}

function sectionMutation<N extends keyof typeof SECTION_OF>(name: N, check?: (tx: Tx, ctx: MemberCtx, merged: WsSettings, input: Record<string, unknown>) => Promise<void> | void) {
  return defineMutation({
    name,
    scope: "workspace",
    schema: SETTINGS_SCHEMAS[name],
    run: async ({ ctx, input, tx, emit }) => {
      const patch = input as Record<string, unknown>;
      assertKeys(ctx, SECTION_OF[name], patch);
      const { settings } = await loadSettings(tx, ctx.workspaceId);
      const merged = { ...settings, ...patch } as WsSettings;
      await check?.(tx, ctx, merged, patch);
      await saveSection(tx, ctx, emit, name, settings, patch);
    },
  });
}

/** Settings → General: owner only (canEditSetting company). A logo is a file uploaded as this workspace's logo. Emits: settings. */
const settingsCompany = sectionMutation("settings.company", async (tx, ctx, merged, input) => {
  if (typeof input.coLogo === "string") await assertFile(tx, ctx, input.coLogo, "logo", ctx.workspaceId);
});

/** Settings → Tasks: default priority, subtask levels; the billable default is the owner's. Emits: settings. */
const settingsTasks = sectionMutation("settings.tasks");

/** Settings → Work schedule, re-validated as Save does (Model:284-331). Emits: settings. */
const settingsWork = sectionMutation("settings.work", (_tx, _ctx, merged) => {
  if (validateWorkSchedule(merged)) throw invalid();
});

/** Settings → Sprints, re-validated (sprintRulesError). Hours are kept for the workspace's people only. Emits: settings. */
const settingsSprints = sectionMutation("settings.sprints", async (tx, ctx, merged, input) => {
  if (sprintRulesError(merged)) throw invalid();
  const ids = [...Object.keys((input.workHours as object) ?? {}), ...Object.keys((input.fullHours as object) ?? {})];
  if (!ids.length) return;
  const rows = await tx
    .select({ userId: schema.memberships.userId })
    .from(schema.memberships)
    .where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), inArray(schema.memberships.userId, ids)));
  const known = new Set(rows.map((r) => r.userId));
  if (ids.some((id) => !known.has(id))) throw invalid();
});

/**
 * Settings → Team → Teams: custom teams, the default team's name and
 * colour, and team photos. A team lists people by email; only emails on the
 * team list stay. Photos merge into the saved ones, team by team; each new
 * one is a file uploaded as a team photo. Emits: settings.
 */
const settingsTeams = defineMutation({
  name: "settings.teams",
  scope: "workspace",
  schema: SETTINGS_SCHEMAS["settings.teams"],
  run: async ({ ctx, input, tx, emit }) => {
    assertKeys(ctx, "team", input);
    const { settings } = await loadSettings(tx, ctx.workspaceId);
    const { teamPhotos, ...rest } = input;
    const patch: Record<string, unknown> = { ...rest };
    // One already saved isn't checked again: a file removed since must not block other changes.
    for (const [team, file] of Object.entries(teamPhotos ?? {})) if (file !== settings.teamPhotos[team]) await assertFile(tx, ctx, file, "teamphoto", ctx.workspaceId);
    const photos = mergeTeamPhotos(settings.teamPhotos, teamPhotos ?? {}, (input.teams ?? settings.teams).map((t) => t.id));
    if (teamPhotos || Object.keys(photos).length < Object.keys(settings.teamPhotos).length) patch.teamPhotos = photos;
    if (input.teams) {
      if (new Set(input.teams.map((t) => t.id)).size !== input.teams.length) throw invalid();
      const listed = new Set(
        (await tx.select({ email: schema.memberships.email }).from(schema.memberships).where(eq(schema.memberships.workspaceId, ctx.workspaceId))).map((r) => normalizeEmail(r.email)),
      );
      patch.teams = input.teams.map((t) => ({ ...t, name: t.name.trim() || "Untitled team", members: [...new Set(t.members.map(normalizeEmail))].filter((e) => listed.has(e)) }));
    }
    await saveSection(tx, ctx, emit, "settings.teams", settings, patch);
  },
});

/**
 * Settings → Departments: the whole list. Tasks (and team-list entries)
 * follow a renamed department and lose a deleted one, in the same
 * transaction (the prototype remapped on save, Model:1215-1222). Emits:
 * settings, and task upd for every task that changed.
 */
const settingsDepts = defineMutation({
  name: "settings.depts",
  scope: "workspace",
  schema: SETTINGS_SCHEMAS["settings.depts"],
  run: async ({ ctx, input, tx, emit }) => {
    assertKeys(ctx, "depts", input);
    const { settings } = await loadSettings(tx, ctx.workspaceId);
    const prev = input.depts.map((d) => d.prev).filter((p): p is string => p !== null);
    // Each loaded department appears once at most, and only one that exists.
    if (new Set(prev).size !== prev.length || prev.some((p) => !settings.depts.some((d) => d.name === p))) throw invalid();
    const remap = deptRemap(settings.depts, input.depts);
    const depts = input.depts.map((d) => ({ name: d.name, color: d.color }));
    if (remap.size) {
      const old = [...remap.keys()];
      const to = sql.join(
        [...remap].map(([from, name]) => sql`when ${from} then ${name}`),
        sql` `,
      );
      const moved = await tx
        .update(schema.tasks)
        .set({ dept: sql`case ${schema.tasks.dept} ${to} else ${schema.tasks.dept} end` })
        .where(and(eq(schema.tasks.workspaceId, ctx.workspaceId), inArray(schema.tasks.dept, old)))
        .returning({ id: schema.tasks.id, projectId: schema.tasks.projectId });
      await tx
        .update(schema.memberships)
        .set({ dept: sql`case ${schema.memberships.dept} ${to} else ${schema.memberships.dept} end` })
        .where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), inArray(schema.memberships.dept, old)));
      for (const t of moved) emit(ev("task", t.id, "upd"), { places: [{ type: "project", id: t.projectId }] });
    }
    await saveSection(tx, ctx, emit, "settings.depts", settings, { depts });
  },
});

/**
 * Profile, Notifications and Preferences: the caller's own settings, in
 * their membership (PERSONAL_SETTING_KEYS; never the workspace's). An
 * avatar is a file uploaded as the caller's avatar. Emits: member upd, to
 * the workspace when what others see changes (name, title, picture), else
 * to the caller only.
 */
const meSettings = defineMutation({
  name: "me.settings",
  scope: "workspace",
  schema: SETTINGS_SCHEMAS["me.settings"],
  run: async ({ ctx, input, tx, emit }) => {
    if (!Object.keys(input).length) throw invalid();
    if (typeof input.avatar === "string") await assertFile(tx, ctx, input.avatar, "avatar", ctx.userId);
    const { notif, ...rest } = input;
    const merged = sql`${schema.memberships.profile} || ${JSON.stringify(rest)}::jsonb`;
    // `notif` merges one level deeper: a tab that doesn't know a switch can't change it.
    const profile = notif ? sql`${merged} || jsonb_build_object('notif', coalesce(${schema.memberships.profile}->'notif', '{}'::jsonb) || ${JSON.stringify(notif)}::jsonb)` : merged;
    await tx
      .update(schema.memberships)
      .set({ profile })
      .where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), eq(schema.memberships.userId, ctx.userId)));
    const seen = "name" in input || "title" in input || "avatar" in input;
    emit(ev("member", ctx.userId, "upd"), seen ? "workspace" : { userId: ctx.userId });
  },
});

/** UI choices (list views, filters, the sidebar's layout): merged into the caller's prefs. No event: nobody else reads them. */
const mePrefs = defineMutation({
  name: "me.prefs",
  scope: "workspace",
  schema: SETTINGS_SCHEMAS["me.prefs"],
  run: async ({ ctx, input, tx }) => {
    await tx
      .update(schema.memberships)
      .set({ prefs: sql`${schema.memberships.prefs} || ${JSON.stringify(input.prefs)}::jsonb` })
      .where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), eq(schema.memberships.userId, ctx.userId)));
  },
});

export const SETTINGS_MUTATIONS: MutationDef[] = [settingsCompany, settingsTasks, settingsDepts, settingsWork, settingsSprints, settingsTeams, meSettings, mePrefs].map(
  (m) => m as unknown as MutationDef,
);
export type { SettingsMutationName };
