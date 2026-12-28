// Settings drafts (feature-inventory B3 §1, Model:174-342), without React.
// Each tab keeps a draft of only the keys that differ from the saved value;
// editing back to the saved value makes the tab clean again. Save sends the
// tab's draft as that section's mutation; personal keys (Profile,
// Notifications, Preferences) go to the caller's own membership
// (`me.settings`), the rest to the workspace (`settings.*`).
//
// Drafts live in this browser tab's UI state only (the prototype kept them
// in sessionStorage, TAB_DRAFT_KEYS); they are never sent until Save.
import type { SettingsTab } from "@/lib/routes";
import type { Mutation } from "@/lib/store";
import {
  mergeTeamPhotos,
  personalOf,
  sprintRulesError,
  validateWorkSchedule,
  type PersonalSettings,
  type SettingsMutationName,
  type WsSettings,
} from "@/lib/settings";
import { canEditSetting } from "@/lib/settingsAccess";
import type { Role } from "@/server/policy";
import type { Snapshot } from "@/server/snapshot";

/** The tabs that keep a draft and show the save bar (the rest act at once). */
export const DRAFT_TABS = ["profile", "notif", "prefs", "company", "tasks", "depts", "work", "sprints", "team"] as const;
export type DraftTab = (typeof DRAFT_TABS)[number];
export type SettingsDrafts = Partial<Record<DraftTab, Record<string, unknown>>>;

/** The keys each tab may draft (permissions.js SETTINGS_SECTIONS, plus the avatar on Profile). */
export const TAB_KEYS: Record<DraftTab, readonly string[]> = {
  profile: ["name", "title", "avatar"],
  notif: ["notif"],
  prefs: ["dateFmt", "time24", "navHidden"],
  company: ["company", "coWeb", "coEmail", "coAddr", "coLogo"],
  tasks: ["defPrio", "billableDefault", "subtaskLevels"],
  depts: ["depts"],
  work: ["workDays", "workStart", "workEnd", "breakDuration", "breakStart", "breakEnd", "breakMode", "breakDays", "breaks"],
  sprints: ["sprintDays", "planMin", "planMax", "workHours", "fullHours"],
  team: ["teams", "defTeamName", "defTeamColor", "teamPhotos"],
};
const PERSONAL: ReadonlySet<DraftTab> = new Set(["profile", "notif", "prefs"]);
const SECTION: Record<DraftTab, string> = { profile: "profile", notif: "notif", prefs: "prefs", company: "company", tasks: "tasks", depts: "depts", work: "work", sprints: "sprints", team: "team" };

export const isDraftTab = (tab: SettingsTab | null | undefined): tab is DraftTab => !!tab && (DRAFT_TABS as readonly string[]).includes(tab);

/** May `role` change `key` on `tab`? The avatar is everyone's own, as the rest of Profile. */
export function canEditKey(role: Role, tab: DraftTab, key: string): boolean {
  if (!TAB_KEYS[tab].includes(key)) return false;
  if (tab === "profile") return true;
  return canEditSetting(role, SECTION[tab], key);
}

/** Whether the tab shows the save bar (Base:10103-10115). */
export function showsSaveBar(role: Role, tab: SettingsTab): boolean {
  if (tab === "profile" || tab === "notif" || tab === "prefs") return true;
  if (tab === "company") return role === "owner";
  if (tab === "tasks" || tab === "depts" || tab === "work" || tab === "sprints" || tab === "team") return role === "owner" || role === "manager";
  return false;
}

/** Saved values a tab edits: the caller's own settings, then the workspace's. */
export type Saved = PersonalSettings & WsSettings;
export function savedOf(server: Pick<Snapshot, "membership" | "me" | "wsSettings">): Saved {
  const own = personalOf(server.membership.profile, { name: server.me.name, title: server.membership.title, prefs: server.membership.prefs });
  return { ...server.wsSettings, ...own };
}

const same = (a: unknown, b: unknown) => JSON.stringify(a ?? null) === JSON.stringify(b ?? null);
/** A department row as saved: a draft's rows also carry the name each had when the page loaded (`prev`). */
const plainDepts = (v: unknown) => (Array.isArray(v) ? v.map((d: { name: string; color: string }) => ({ name: d.name, color: d.color })) : v);
const copy = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

/**
 * editSettings (Model:241-268): `patch` into the tab's draft. Keys the tab
 * doesn't save, or the role may not change, are dropped; a key back at its
 * saved value leaves the draft. `teamPhotos` holds only the photos that
 * changed, so it leaves the draft when it is empty.
 */
export function editDraft(drafts: SettingsDrafts, tab: DraftTab, patch: Record<string, unknown>, saved: Saved, role: Role): SettingsDrafts {
  const next = { ...(drafts[tab] ?? {}) };
  for (const [key, value] of Object.entries(patch)) {
    if (!canEditKey(role, tab, key)) continue;
    const clean = key === "teamPhotos" ? !Object.keys(value as object).length : same(key === "depts" ? plainDepts(value) : value, (saved as Record<string, unknown>)[key]);
    if (clean) delete next[key];
    else next[key] = copy(value);
  }
  const out = { ...drafts };
  if (Object.keys(next).length) out[tab] = next;
  else delete out[tab];
  return out;
}

/** The team photos the draft changes: team id to file id, or "" for one taken away. */
export const draftPhotos = (drafts: SettingsDrafts) => (drafts.team?.teamPhotos ?? {}) as Record<string, string>;

/** The values a tab shows: saved, with its draft over them (team photos one by one). */
export const currentOf = (saved: Saved, drafts: SettingsDrafts, tab: DraftTab): Saved =>
  ({ ...saved, ...(drafts[tab] ?? {}), ...(tab === "team" ? { teamPhotos: { ...saved.teamPhotos, ...draftPhotos(drafts) } } : {}) }) as Saved;

export const tabDirty = (drafts: SettingsDrafts, tab: SettingsTab | null) => isDraftTab(tab) && Object.keys(drafts[tab] ?? {}).length > 0;
export const anyDirty = (drafts: SettingsDrafts) => DRAFT_TABS.some((t) => Object.keys(drafts[t] ?? {}).length > 0);

/** Why the tab can't be saved as it is ("" when it can): the Work schedule's and Sprint rules' checks (Model:284-331). */
export function saveError(tab: DraftTab, current: Saved): string {
  if (tab === "work") return validateWorkSchedule(current);
  if (tab === "sprints") return sprintRulesError(current);
  return "";
}

const MUTATION: Partial<Record<DraftTab, SettingsMutationName>> = {
  company: "settings.company",
  tasks: "settings.tasks",
  work: "settings.work",
  sprints: "settings.sprints",
  depts: "settings.depts",
  team: "settings.teams",
};

/** Personal keys into the caller's membership (and what others see of them). */
function applyPersonal(patch: Record<string, unknown>) {
  return (s: Snapshot): Snapshot => {
    const profile = { ...((s.membership.profile as Record<string, unknown> | null) ?? {}), ...patch };
    const own = personalOf(profile, { name: s.me.name, title: s.membership.title });
    const image = own.avatar ? `/api/files/${encodeURIComponent(own.avatar)}` : s.me.image;
    return {
      ...s,
      membership: { ...s.membership, profile },
      me: { ...s.me, name: own.name },
      people: s.people.map((p) => (p.id === s.me.id ? { ...p, name: own.name, title: own.title, image } : p)),
    };
  };
}

/** Workspace keys into the snapshot's settings, and the task screens' copy of them. */
function applyWorkspace(patch: Record<string, unknown>) {
  return (s: Snapshot): Snapshot => {
    const ws = { ...s.wsSettings, ...patch, ...(patch.depts ? { depts: plainDepts(patch.depts) } : {}) } as WsSettings;
    // As the server merges them (server/settings.ts settingsTeams).
    if (patch.teams || patch.teamPhotos) ws.teamPhotos = mergeTeamPhotos(s.wsSettings.teamPhotos, (patch.teamPhotos ?? {}) as Record<string, string>, ws.teams.map((t) => t.id));
    return {
      ...s,
      wsSettings: ws,
      workspace: { ...s.workspace, company: ws.company, logo: ws.coLogo ? `/api/files/${encodeURIComponent(ws.coLogo)}` : "" },
      settings: {
        ...s.settings,
        defPrio: ws.defPrio,
        depts: ws.depts.map((d) => ({ name: d.name, color: d.color })),
        subtaskLevels: ws.subtaskLevels,
        work: { workStart: ws.workStart, workEnd: ws.workEnd, breakStart: ws.breakStart, breakEnd: ws.breakEnd, breakDuration: ws.breakDuration, breakDays: ws.breakDays, breaks: ws.breaks as Snapshot["settings"]["work"]["breaks"] },
      },
    };
  };
}

/**
 * The store mutation that saves `tab`'s draft (saveSettings, Model:284-331).
 * A Departments draft's rows carry `prev`, which `settings.depts` takes as is.
 */
export function saveMutation(tab: DraftTab, draft: Record<string, unknown>): Mutation<Snapshot> {
  if (PERSONAL.has(tab)) return { name: "me.settings", args: draft, apply: applyPersonal(draft) };
  return { name: MUTATION[tab]!, args: draft, apply: applyWorkspace(draft) };
}

/**
 * Settings → Team and roles: invite, change a role, remove. They act at once
 * (docs/differences.md #42), not through the save bar.
 */
export function memberMutation(name: "member.invite" | "member.setRole" | "member.remove", args: { email: string; role?: "manager" | "member" | "guest" }): Mutation<Snapshot> {
  const email = args.email.trim().toLowerCase();
  const is = (e?: string) => (e ?? "").toLowerCase() === email;
  const apply = (s: Snapshot): Snapshot => {
    if (name === "member.invite") {
      if (s.invites.some((i) => is(i.email)) || s.people.some((p) => is(p.email))) return s;
      return { ...s, invites: [...s.invites, { email, role: args.role!, name: "", title: "", dept: "", invitedBy: s.me.id }] };
    }
    if (name === "member.setRole") {
      return { ...s, people: s.people.map((p) => (is(p.email) ? { ...p, role: args.role! } : p)), invites: s.invites.map((i) => (is(i.email) ? { ...i, role: args.role! } : i)) };
    }
    return { ...s, people: s.people.filter((p) => !is(p.email)), invites: s.invites.filter((i) => !is(i.email)) };
  };
  return { name, args: name === "member.remove" ? { email } : { email, role: args.role }, apply };
}
