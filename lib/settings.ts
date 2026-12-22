// Settings (feature-inventory Part B3): the workspace part of the
// prototype's DEFAULT_SETTINGS (model/defaults.js:98-148), the per-section
// keys and who may save them (model/permissions.js SETTINGS_SECTIONS,
// canEditSetting), the Work schedule and Sprint rules checks
// (lib/workSchedule.js validateWorkSchedule, model/sprintRules.js
// sprintRulesError), and each settings and member mutation's input schema,
// checked again on the server (server/settings.ts, server/members.ts).
// Pure: the client and the server both run it.
import { z } from "zod";
import { ID_PATTERN } from "./ids.ts";
import { asStatusList, PRIORITIES, type StatusTemplate } from "./tasks.ts";
import { breakMinutesFor, parseWorkDuration, workdayMinutes, type WorkSchedule } from "./estimates.ts";

export type SettingsRole = "owner" | "manager" | "member" | "guest";

/** lib/colors.js TEAM_COLORS: [background, text, dot] per palette key (departments and teams). */
export const TEAM_COLORS = {
  blue: ["#E6F4FF", "#0060AD", "#0091FF"],
  purple: ["#F3E8FF", "#6B21A8", "#A855F7"],
  pink: ["#FCE7F3", "#9D174D", "#EC4899"],
  red: ["#FEE2E2", "#991B1B", "#EF4444"],
  orange: ["#FFEDD5", "#9A3412", "#F97316"],
  amber: ["#FEF3C7", "#92400E", "#F59E0B"],
  green: ["#DCFCE7", "#166534", "#22C55E"],
  teal: ["#CCFBF1", "#115E59", "#14B8A6"],
  indigo: ["#E0E7FF", "#3730A3", "#6366F1"],
  gray: ["#F3F4F6", "#374151", "#6B7280"],
} as const satisfies Record<string, readonly [string, string, string]>;
export type TeamColorKey = keyof typeof TEAM_COLORS;
export const TEAM_COLOR_KEYS = Object.keys(TEAM_COLORS) as TeamColorKey[];

/** The keys each Settings tab may save (permissions.js SETTINGS_SECTIONS). Members are their own mutations here. */
export const SETTINGS_SECTIONS = {
  profile: ["name", "title"],
  notif: ["notif"],
  prefs: ["dateFmt", "time24", "navHidden"],
  tasks: ["defPrio", "billableDefault", "subtaskLevels"],
  company: ["company", "coWeb", "coEmail", "coAddr", "coLogo"],
  depts: ["depts"],
  work: ["workDays", "workStart", "workEnd", "breakDuration", "breakStart", "breakEnd", "breakMode", "breakDays", "breaks"],
  sprints: ["sprintDays", "planMin", "planMax", "workHours", "fullHours"],
  team: ["members", "teams", "defTeamName", "defTeamColor"],
} as const;
export type SettingsSection = keyof typeof SETTINGS_SECTIONS;

/** Saved into the person's own membership, never the workspace (permissions.js PERSONAL_SETTING_KEYS), plus the avatar. */
export const PERSONAL_SETTING_KEYS = ["name", "title", "notif", "dateFmt", "time24", "navHidden", "avatar"] as const;

const isLimited = (role: SettingsRole) => role === "member" || role === "guest";

/**
 * canEditSetting (permissions.js:73-83): who may change a section's key.
 * company and the billable default are the owner's; tasks, departments,
 * work schedule, sprint rules and the team are owners' and managers';
 * profile, notifications and preferences are everyone's own.
 */
export function canEditSetting(role: SettingsRole, section: string, key: string): boolean {
  if (section === "team" && key === "members") return !isLimited(role);
  if (section === "company" || (section === "tasks" && key === "billableDefault")) return role === "owner";
  if (["tasks", "depts", "work", "sprints", "team"].includes(section)) return !isLimited(role);
  return ["profile", "notif", "prefs"].includes(section);
}

/** Notification switches (Settings → Notifications), for the Inbox and push alike, and their defaults: all on but status. */
export const NOTIF_KEYS = ["assign", "mention", "like", "comment", "due", "status", "sprint", "approval"] as const;
export type NotifKey = (typeof NOTIF_KEYS)[number];
export const DEFAULT_NOTIF: Record<NotifKey | "digest", boolean> = { assign: true, mention: true, like: true, comment: true, due: true, status: false, sprint: true, approval: true, digest: false };
/** On unless switched off; `status` only when switched on (Base:10535). */
export const notifOn = (notif: unknown, key: NotifKey): boolean => {
  const v = (notif as Record<string, unknown> | null | undefined)?.[key];
  return key === "status" ? v === true : v !== false;
};

/** Sidebar items a person may hide (SidebarItemsSection.jsx). Dashboard and Inbox always show. */
export const NAV_KEYS = ["mytasks", "managing", "timesheet", "workload", "sprints", "team", "favorites"] as const;

export type Dept = { name: string; color: string };
export type Team = { id: string; name: string; color: string; members: string[] };

/** The workspace's settings as the app reads them: DEFAULT_SETTINGS' workspace keys over what is stored. */
export type WsSettings = {
  company: string;
  coWeb: string;
  coEmail: string;
  coAddr: string;
  /** The logo's file id (Settings → General), or "". */
  coLogo: string;
  defPrio: string;
  billableDefault: boolean;
  subtaskLevels: number;
  depts: Dept[];
  teams: Team[];
  defTeamName: string;
  defTeamColor: string;
  workDays: number[];
  workStart: string;
  workEnd: string;
  breakStart: string;
  breakEnd: string;
  breakDuration?: string;
  breakMode?: string;
  breakDays?: number[];
  breaks?: Record<string, { duration?: string; s?: string; e?: string }>;
  sprintDays: number;
  planMin: number;
  planMax: number;
  workHours: Record<string, string>;
  fullHours: Record<string, string>;
  /** Status lists saved as templates (the status editor). */
  statusTemplates: StatusTemplate[];
};

const str = (v: unknown, d = "") => (typeof v === "string" ? v : d);
const num = (v: unknown, d: number) => (typeof v === "number" && Number.isFinite(v) ? v : d);
const strMap = (v: unknown): Record<string, string> =>
  v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).filter((e): e is [string, string] => typeof e[1] === "string")) : {};

/** Defaults over the stored jsonb; anything malformed falls back to its default. */
export function wsSettingsOf(stored: unknown): WsSettings {
  const s = (stored && typeof stored === "object" ? stored : {}) as Record<string, unknown>;
  const depts = Array.isArray(s.depts)
    ? s.depts.filter((d): d is { name: string; color?: unknown } => !!d && typeof (d as { name?: unknown }).name === "string").map((d) => ({ name: d.name, color: str(d.color, "gray") }))
    : [];
  const teams = Array.isArray(s.teams)
    ? s.teams
        .filter((t): t is Record<string, unknown> => !!t && typeof t === "object" && typeof (t as { id?: unknown }).id === "string")
        .map((t) => ({ id: t.id as string, name: str(t.name), color: str(t.color, "blue"), members: Array.isArray(t.members) ? t.members.filter((m): m is string => typeof m === "string") : [] }))
    : [];
  const workDays = Array.isArray(s.workDays) ? s.workDays.filter((d): d is number => Number.isInteger(d) && (d as number) >= 0 && (d as number) <= 6) : [1, 2, 3, 4, 5];
  const out: WsSettings = {
    company: str(s.company),
    coWeb: str(s.coWeb),
    coEmail: str(s.coEmail),
    coAddr: str(s.coAddr),
    coLogo: str(s.coLogo),
    defPrio: str(s.defPrio, "Normal"),
    billableDefault: s.billableDefault === true,
    subtaskLevels: num(s.subtaskLevels, 3),
    depts,
    teams,
    defTeamName: str(s.defTeamName),
    defTeamColor: str(s.defTeamColor, "blue"),
    workDays: workDays.length ? workDays : [1, 2, 3, 4, 5],
    workStart: str(s.workStart, "09:00"),
    workEnd: str(s.workEnd, "18:00"),
    breakStart: str(s.breakStart, "13:00"),
    breakEnd: str(s.breakEnd, "14:00"),
    sprintDays: s.sprintDays as number,
    planMin: s.planMin as number,
    planMax: s.planMax as number,
    workHours: strMap(s.workHours),
    fullHours: strMap(s.fullHours),
    statusTemplates: Array.isArray(s.statusTemplates)
      ? s.statusTemplates.flatMap((t: { id?: unknown; name?: unknown; statuses?: unknown } | null) => {
          const statuses = asStatusList(t?.statuses);
          return t && typeof t.id === "string" && typeof t.name === "string" && statuses ? [{ id: t.id, name: t.name, statuses }] : [];
        })
      : [],
  };
  // Sprint rules keep what is stored (sprintRules.js reads them through its own checks), or the defaults.
  out.sprintDays = s.sprintDays === undefined ? 10 : (s.sprintDays as number);
  out.planMin = s.planMin === undefined ? 70 : (s.planMin as number);
  out.planMax = s.planMax === undefined ? 100 : (s.planMax as number);
  if (typeof s.breakDuration === "string") out.breakDuration = s.breakDuration;
  if (typeof s.breakMode === "string") out.breakMode = s.breakMode;
  if (Array.isArray(s.breakDays)) out.breakDays = s.breakDays.filter((d): d is number => Number.isInteger(d));
  if (s.breaks && typeof s.breaks === "object" && !Array.isArray(s.breaks)) out.breaks = s.breaks as WsSettings["breaks"];
  return out;
}

/** The work schedule as the estimate helpers read it. */
export const workScheduleOf = (s: WsSettings): WorkSchedule => ({
  workStart: s.workStart,
  workEnd: s.workEnd,
  breakStart: s.breakStart,
  breakEnd: s.breakEnd,
  breakDuration: s.breakDuration,
  breakDays: s.breakDays,
  breaks: s.breaks as WorkSchedule["breaks"],
});

/**
 * validateWorkSchedule (workSchedule.js:27-50): "" when the schedule can be
 * saved, else the message the save bar shows.
 */
export function validateWorkSchedule(s: Pick<WsSettings, "workStart" | "workEnd" | "workDays" | "breakDuration" | "breakDays" | "breaks" | "breakStart" | "breakEnd">): string {
  const day = workdayMinutes(s);
  if (!day) return "End time must be after start time.";
  const texts = [s.breakDuration, ...(s.breakDays || []).filter((d) => (s.workDays || []).includes(d)).map((d) => s.breaks?.[d]?.duration)];
  if (texts.filter((t) => t !== undefined).some((t) => parseWorkDuration(t) === null)) return "Enter break time like 1h or 30m.";
  const w = s as WorkSchedule;
  if ([undefined, ...(s.workDays || [])].some((d) => breakMinutesFor(w, d) >= day)) return "Break time must be shorter than the working schedule.";
  return "";
}

export const MAX_SPRINT_DAYS = 60;
const validDays = (d: unknown) => Number.isInteger(d) && (d as number) >= 1 && (d as number) <= MAX_SPRINT_DAYS;
const validPercent = (n: unknown) => Number.isInteger(n) && (n as number) >= 0 && (n as number) <= 100;
export const validPlanLimits = (min: unknown, max: unknown) => validPercent(min) && validPercent(max) && (max as number) > 0 && (min as number) <= (max as number);
/** A day's minutes from "4h", "4h 30m", "4"; null when it can't be used (sprintRules.js dayMinutes). */
export function dayMinutes(text: unknown): number | null {
  const mins = parseWorkDuration(text);
  return mins !== null && mins > 0 && mins <= 24 * 60 ? mins : null;
}
export const validSprintDays = validDays;

/** sprintRulesError (sprintRules.js): "" when the rules can be saved. */
export function sprintRulesError(s: Pick<WsSettings, "sprintDays" | "planMin" | "planMax" | "workHours" | "fullHours">): string {
  if (!validDays(s.sprintDays)) return `Sprint length must be 1 to ${MAX_SPRINT_DAYS} working days.`;
  if (!validPlanLimits(s.planMin, s.planMax)) return "Planned hours must be from 0 to 100%, with the minimum not above the maximum.";
  const bad = [...Object.values(s.workHours || {}), ...Object.values(s.fullHours || {})].some((t) => dayMinutes(t) === null);
  return bad ? "Enter hours a day like 4h or 4h 30m." : "";
}

/** The invite form's email check (Base:8794-8832). */
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const normalizeEmail = (email: string) => email.trim().toLowerCase();

// ---------------------------------------------------------------------------
// Mutation schemas. Server-owned fields (the workspace, who invited, status,
// user ids, positions) are in none of them (security.md §8.3).
// ---------------------------------------------------------------------------

const color = z.union([z.enum(TEAM_COLOR_KEYS as [TeamColorKey, ...TeamColorKey[]]), z.string().regex(/^#[0-9a-fA-F]{6}$/)]);
/** A file id, or "" for none. */
const fileRef = z.union([z.literal(""), z.string().regex(ID_PATTERN)]);
const clock = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const durationText = z.string().max(20);
const weekday = z.number().int().min(0).max(6);
const email = z.string().trim().toLowerCase().max(254).regex(EMAIL_RE);
/** Roles a person can be given: never the owner (one owner, no transfer, security.md §3). No default (SEC-3). */
export const MEMBER_ROLES = ["manager", "member", "guest"] as const;
const memberRole = z.enum(MEMBER_ROLES);
const ref = z.string().min(1).max(64);

/** UI choices saved per person (PER_ACCOUNT_KEYS, mockData.js:222-283; the sidebar's layout): ui/shell/prefsSync.ts. */
export const PREF_KEYS = [
  "collapsed",
  "favSecOpen",
  "wsSecOpen",
  "closed",
  "fdSecClosed",
  "pjSecClosed",
  "projTab",
  "mtGroupBy",
  "mtView",
  "mtSubMode",
  "mtSubOpen",
  "mtClosed",
  "mtFilters",
  "mgFilters",
  "pjFilters",
  "filters",
  "showDone",
  "openGroups",
  "mtQuery",
  "mtNew",
  "actHidden",
  // The time views (Phase 11, feature-inventory B2 §0.9).
  "tsView",
  "tsExtra",
  "tsHideWk",
  "trPrefs",
  "wlShowDone",
  "wlHideWk",
] as const;
export type PrefKey = (typeof PREF_KEYS)[number];
const PREFS_MAX = 64 * 1024;

export const SETTINGS_SCHEMAS = {
  /** Settings → General (owner only). */
  "settings.company": z
    .object({
      company: z.string().max(200).optional(),
      coWeb: z.string().max(500).optional(),
      coEmail: z.string().max(254).optional(),
      coAddr: z.string().max(1000).optional(),
      coLogo: fileRef.optional(),
    })
    .strict(),
  /** Settings → Tasks (the billable default is the owner's). The status list is statuses.set. */
  "settings.tasks": z
    .object({
      defPrio: z.enum(PRIORITIES).optional(),
      billableDefault: z.boolean().optional(),
      subtaskLevels: z.number().int().min(1).max(5).optional(),
    })
    .strict(),
  /**
   * Settings → Departments: the whole list. `prev` is the name a row had
   * when the page loaded (null for a new one): tasks follow a rename, and
   * lose a department that is gone.
   */
  "settings.depts": z
    .object({ depts: z.array(z.object({ name: z.string().trim().min(1).max(100), color, prev: z.string().max(100).nullable() }).strict()).max(200) })
    .strict(),
  "settings.work": z
    .object({
      workDays: z.array(weekday).min(1).max(7).optional(),
      workStart: clock.optional(),
      workEnd: clock.optional(),
      breakDuration: durationText.optional(),
      breakStart: clock.optional(),
      breakEnd: clock.optional(),
      breakMode: z.enum(["duration", "times", "same", "days"]).optional(),
      breakDays: z.array(weekday).max(7).optional(),
      breaks: z.partialRecord(z.enum(["0", "1", "2", "3", "4", "5", "6"]), z.object({ duration: durationText.optional(), s: clock.optional(), e: clock.optional() }).strict()).optional(),
    })
    .strict(),
  "settings.sprints": z
    .object({
      sprintDays: z.number().int().optional(),
      planMin: z.number().int().optional(),
      planMax: z.number().int().optional(),
      workHours: z.record(ref, durationText).optional(),
      fullHours: z.record(ref, durationText).optional(),
    })
    .strict(),
  /** Settings → Team → Teams: custom teams (members by email) and the default team's name and colour. */
  "settings.teams": z
    .object({
      teams: z.array(z.object({ id: ref, name: z.string().max(100), color, members: z.array(email).max(1000) }).strict()).max(200).optional(),
      defTeamName: z.string().max(100).optional(),
      defTeamColor: color.optional(),
    })
    .strict(),
  /** Profile, Notifications and Preferences: the caller's own (PERSONAL_SETTING_KEYS). */
  "me.settings": z
    .object({
      name: z.string().max(100).optional(),
      title: z.string().max(100).optional(),
      notif: z.object({ assign: z.boolean(), mention: z.boolean(), like: z.boolean(), comment: z.boolean(), due: z.boolean(), status: z.boolean(), sprint: z.boolean().optional(), approval: z.boolean().optional(), digest: z.boolean().optional() }).strict().optional(),
      dateFmt: z.enum(["text", "mdy", "dmy", "ymd"]).optional(),
      time24: z.boolean().optional(),
      navHidden: z.array(z.enum(NAV_KEYS)).max(NAV_KEYS.length).optional(),
      avatar: fileRef.optional(),
    })
    .strict(),
  /** UI choices (list views, filters, the sidebar's layout): the caller's own, merged key by key. */
  "me.prefs": z
    .object({ prefs: z.partialRecord(z.enum(PREF_KEYS), z.unknown()).refine((p) => JSON.stringify(p).length <= PREFS_MAX) })
    .strict(),
  /** Settings → Team → Members and roles (owners and managers). Re-inviting someone removed is an invite. */
  "member.invite": z.object({ email, role: memberRole }).strict(),
  "member.setRole": z.object({ email, role: memberRole }).strict(),
  "member.remove": z.object({ email }).strict(),
} as const;

export type SettingsMutationName = keyof typeof SETTINGS_SCHEMAS;
export type SettingsArgs<N extends SettingsMutationName> = z.infer<(typeof SETTINGS_SCHEMAS)[N]>;

/** The section whose canEditSetting rule a workspace settings mutation follows. */
export const SECTION_OF = {
  "settings.company": "company",
  "settings.tasks": "tasks",
  "settings.depts": "depts",
  "settings.work": "work",
  "settings.sprints": "sprints",
  "settings.teams": "team",
} as const satisfies Partial<Record<SettingsMutationName, SettingsSection>>;

/**
 * remapTaskDepartments, by the names rows had when the page loaded rather
 * than the prototype's guess (links.js:268-299): a renamed department's
 * tasks follow it, a removed one's lose it. Old name → new name ("" = none).
 */
export function deptRemap(before: Dept[], after: { name: string; prev: string | null }[]): Map<string, string> {
  const map = new Map<string, string>();
  const kept = new Set(after.map((d) => d.prev).filter((p): p is string => p !== null));
  for (const d of after) if (d.prev !== null && d.prev !== d.name) map.set(d.prev, d.name);
  for (const d of before) if (!kept.has(d.name)) map.set(d.name, "");
  return map;
}

/** A person's own settings as the app reads them (Profile, Notifications, Preferences). */
export type PersonalSettings = {
  name: string;
  title: string;
  notif: Record<NotifKey | "digest", boolean>;
  dateFmt: "text" | "mdy" | "dmy" | "ymd";
  time24: boolean;
  navHidden: string[];
  /** The avatar's file id, or "". */
  avatar: string;
};

/**
 * Reads PERSONAL_SETTING_KEYS from a membership's profile: the top-level
 * keys `me.settings` writes, then the imported `profile.settings` (the seed's
 * owner kept theirs there), then the defaults (Base:285-287: never the
 * workspace's value). `fallback` gives the name and title from the user and
 * membership rows, and the prefs an older hidden-sidebar list is read from.
 */
export function personalOf(profile: unknown, fallback: { name?: string; title?: string; prefs?: unknown } = {}): PersonalSettings {
  const p = (profile && typeof profile === "object" ? profile : {}) as Record<string, unknown>;
  const legacy = (p.settings && typeof p.settings === "object" ? p.settings : {}) as Record<string, unknown>;
  const get = (k: string) => (p[k] !== undefined ? p[k] : legacy[k]);
  const notifRaw = (get("notif") && typeof get("notif") === "object" ? get("notif") : {}) as Record<string, unknown>;
  const notif = { ...DEFAULT_NOTIF };
  for (const k of Object.keys(notif) as (keyof typeof notif)[]) if (typeof notifRaw[k] === "boolean") notif[k] = notifRaw[k] as boolean;
  const fmt = get("dateFmt");
  // The sidebar's hidden items were account state before Settings saved them (accountStates.navHidden).
  const nav = get("navHidden") ?? (fallback.prefs as { navHidden?: unknown } | null | undefined)?.navHidden;
  return {
    name: str(p.name).trim() || fallback.name || "",
    title: str(p.title).trim() || fallback.title || "",
    notif,
    dateFmt: fmt === "mdy" || fmt === "dmy" || fmt === "ymd" ? fmt : fmt === "nmdy" ? "mdy" : fmt === "ndmy" ? "dmy" : "text",
    time24: get("time24") === true,
    navHidden: Array.isArray(nav) ? nav.filter((k): k is string => typeof k === "string" && (NAV_KEYS as readonly string[]).includes(k)) : [],
    avatar: str(get("avatar")),
  };
}

/** A stored file's URL (logo, avatar); "" for none. */
export const fileUrl = (id: string) => (id ? `/api/files/${encodeURIComponent(id)}` : "");
