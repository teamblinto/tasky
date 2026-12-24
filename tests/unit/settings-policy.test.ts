// SEC-1, settings and team-list rows (security.md §5): every persona × every
// settings section and key, and every member action × target role, as
// tables. Personas: owner, manager, member, guest, and a removed user (no
// active membership, so no actor and no role). The DB-backed refusals per
// mutation are in tests/db/settings.test.ts. Also: the department remap.
import { describe, expect, it } from "vitest";
import { canMember, type Actor, type MemberAction, type Role } from "@/server/policy";
import { deptRemap, SETTINGS_SCHEMAS } from "@/lib/settings";
import { canEditSetting, SETTINGS_SECTIONS } from "@/lib/settingsAccess";

const PERSONAS = ["owner", "manager", "member", "guest", "removed"] as const;
type Persona = (typeof PERSONAS)[number];
const actorOf = (p: Persona): Actor => (p === "removed" ? null : { userId: p, role: p as Role });
/** What a removed user may change: nothing (no membership, no role: runMutation answers 403 first). */
const canEdit = (p: Persona, section: string, key: string) => p !== "removed" && canEditSetting(p as Role, section, key);

const OWNER: Persona[] = ["owner"];
const STAFF: Persona[] = ["owner", "manager"];
const EVERYONE: Persona[] = ["owner", "manager", "member", "guest"];

describe("SEC-1: settings rows (canEditSetting)", () => {
  // security.md §5: company and billable default O; tasks, departments,
  // work schedule, sprint rules and the team list O + Mg; own settings all.
  const ROWS: [section: keyof typeof SETTINGS_SECTIONS, allowed: Persona[], except?: Record<string, Persona[]>][] = [
    ["company", OWNER],
    ["tasks", STAFF, { billableDefault: OWNER }],
    ["depts", STAFF],
    ["work", STAFF],
    ["sprints", STAFF],
    ["team", STAFF],
    ["profile", EVERYONE],
    ["notif", EVERYONE],
    ["prefs", EVERYONE],
  ];
  for (const [section, allowed, except] of ROWS) {
    for (const key of SETTINGS_SECTIONS[section]) {
      const who = except?.[key] ?? allowed;
      it(`${section}.${key}: ${who.join(", ")}`, () => {
        for (const p of PERSONAS) expect(canEdit(p, section, key), `${p} ${section}.${key}`).toBe(who.includes(p));
      });
    }
  }
  it("an unknown section is nobody's", () => {
    for (const p of PERSONAS) expect(canEdit(p, "trash", "x")).toBe(false);
  });
});

describe("SEC-1: team-list rows (canMember)", () => {
  // O5 default: managers act on managers and on themselves (prototype, F13/D1); nobody on the owner.
  const ROWS: [label: string, action: MemberAction, target: { role: Role } | null, allowed: Persona[]][] = [
    ["invite", "invite", null, STAFF],
    ["change a manager's role", "role", { role: "manager" }, STAFF],
    ["change a member's role", "role", { role: "member" }, STAFF],
    ["change a guest's role", "role", { role: "guest" }, STAFF],
    ["change the owner's role", "role", { role: "owner" }, []],
    ["remove a manager", "remove", { role: "manager" }, STAFF],
    ["remove a member", "remove", { role: "member" }, STAFF],
    ["remove a guest", "remove", { role: "guest" }, STAFF],
    ["remove the owner", "remove", { role: "owner" }, []],
  ];
  for (const [label, action, target, allowed] of ROWS) {
    it(`${label}: ${allowed.join(", ") || "nobody"}`, () => {
      for (const p of PERSONAS) expect(canMember(actorOf(p), action, target), `${p}: ${label}`).toBe(allowed.includes(p));
    });
  }
  it("an invite never names a target, a change always does", () => {
    expect(canMember(actorOf("owner"), "invite", { role: "member" })).toBe(false);
    expect(canMember(actorOf("owner"), "role", null)).toBe(false);
    expect(canMember(actorOf("owner"), "remove", null)).toBe(false);
  });
});

describe("SEC-3: no role is defaulted, the owner role is never given", () => {
  it("an invite or role change without a role, or with owner, is invalid", () => {
    expect(SETTINGS_SCHEMAS["member.invite"].safeParse({ email: "a@b.co" }).success).toBe(false);
    expect(SETTINGS_SCHEMAS["member.invite"].safeParse({ email: "a@b.co", role: "owner" }).success).toBe(false);
    expect(SETTINGS_SCHEMAS["member.setRole"].safeParse({ email: "a@b.co", role: "owner" }).success).toBe(false);
    expect(SETTINGS_SCHEMAS["member.setRole"].safeParse({ email: "a@b.co", role: "" }).success).toBe(false);
    expect(SETTINGS_SCHEMAS["member.invite"].safeParse({ email: "a@b.co", role: "guest" }).success).toBe(true);
  });
  it("emails are trimmed and lower-cased, and checked like the invite form", () => {
    expect(SETTINGS_SCHEMAS["member.invite"].parse({ email: "  Ana@Example.COM ", role: "member" }).email).toBe("ana@example.com");
    for (const bad of ["", "ana", "ana@", "ana@example", "a b@example.com"]) expect(SETTINGS_SCHEMAS["member.invite"].safeParse({ email: bad, role: "member" }).success, bad).toBe(false);
  });
});

describe("department remap (by the loaded names, not a guess)", () => {
  const before = [
    { name: "Design", color: "purple" },
    { name: "Development", color: "blue" },
    { name: "Marketing", color: "pink" },
  ];
  it("a rename moves tasks, a delete clears them, a new one touches nothing", () => {
    const map = deptRemap(before, [
      { name: "Product design", prev: "Design" },
      { name: "Development", prev: "Development" },
      { name: "Sales", prev: null },
    ]);
    expect(Object.fromEntries(map)).toEqual({ Design: "Product design", Marketing: "" });
  });
  it("a swap of names is two renames, applied against the old values", () => {
    const map = deptRemap(before, [
      { name: "Development", prev: "Design" },
      { name: "Design", prev: "Development" },
      { name: "Marketing", prev: "Marketing" },
    ]);
    expect(Object.fromEntries(map)).toEqual({ Design: "Development", Development: "Design" });
  });
});
