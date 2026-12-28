// Who may change what in Settings (docs/security.md §5): the keys of each
// section and the roles that may save them, the roles a person can be given,
// and how people are matched by email. The client and the server both run it.
// runner/src/risk.ts: a change here waits for a person; lib/settings.ts holds the rest.
import { z } from "zod";
import type { SettingsArgs } from "./settings.ts";

export type SettingsRole = "owner" | "manager" | "member" | "guest";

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
  team: ["members", "teams", "defTeamName", "defTeamColor", "teamPhotos"],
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

/** The sections that have every key of a mutation. */
type SectionWith<K> = { [S in SettingsSection]: Exclude<K, (typeof SETTINGS_SECTIONS)[S][number]> extends never ? S : never }[SettingsSection];
type SectionMutation = "settings.company" | "settings.tasks" | "settings.depts" | "settings.work" | "settings.sprints" | "settings.teams";

/**
 * The section whose canEditSetting rule a workspace settings mutation
 * follows. A key added to its schema in lib/settings.ts must be one of the
 * section's, or this doesn't compile.
 */
export const SECTION_OF = {
  "settings.company": "company",
  "settings.tasks": "tasks",
  "settings.depts": "depts",
  "settings.work": "work",
  "settings.sprints": "sprints",
  "settings.teams": "team",
} as const satisfies { [N in SectionMutation]: SectionWith<keyof SettingsArgs<N>> };

/** The invite form's email check (Base:8794-8832). */
export const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
export const normalizeEmail = (email: string) => email.trim().toLowerCase();

export const email = z.string().trim().toLowerCase().max(254).regex(EMAIL_RE);

/** Roles a person can be given: never the owner (one owner, no transfer, security.md §3). No default (SEC-3). */
export const MEMBER_ROLES = ["manager", "member", "guest"] as const;
const memberRole = z.enum(MEMBER_ROLES);

export const MEMBER_SCHEMAS = {
  /** Settings → Team → Members and roles (owners and managers). Re-inviting someone removed is an invite. */
  "member.invite": z.object({ email, role: memberRole }).strict(),
  "member.setRole": z.object({ email, role: memberRole }).strict(),
  "member.remove": z.object({ email }).strict(),
} as const;
