// The workspace Settings tabs' view values (Base:8764-10494, the `sg` fields
// General … Team and roles read): General (`co`), Tasks, Departments, Work
// schedule, Sprints (sprintRules.js sprintRulesVals) and Team and roles, with
// their menus (MemberMenu, RolePickerMenu, DepartmentMenu, the colour picker,
// TeamMenu, TeamPeoplePicker, TimePickerMenu). Edits go into the tab's draft
// (settingsModel.ts) and are saved with the save bar; member changes (invite,
// role, remove) act at once (docs/differences.md #42).
import type { ChangeEvent, KeyboardEvent, MouseEvent } from "react";
import { formatTime, type DateFormatPrefs } from "@/lib/dateFormat";
import { breakMinutesFor, formatDuration, workdayMinutes } from "@/lib/estimates";
import { PICTURE_LIMIT } from "@/lib/files";
import { createId } from "@/lib/ids";
import { dayMinutes, fileUrl, sprintRulesError, validateWorkSchedule, validPlanLimits, validSprintDays, workScheduleOf, type Team } from "@/lib/settings";
import { EMAIL_RE } from "@/lib/settingsAccess";
import { deptColors, initialsOf as wordInitials } from "@/lib/selectors/tasks";
import { moveItem } from "@/lib/sortable";
import { DEFAULT_STATUSES, normalizeStatusList, PRIORITIES, STATUS_GROUPS, statusGroupOf, subtaskLevelLimit } from "@/lib/tasks";
import type { Role } from "@/server/policy";
import type { Snapshot } from "@/server/snapshot";
import { PRIORITY_COLORS, TEAM_COLORS } from "@/ui/palette";
import { openStatusEditor } from "@/ui/places/statusEditorValues";
import type { SettingsMenu, SgUi, UiState } from "@/ui/shell/viewModel";
import { currentOf, draftPhotos, editDraft, memberMutation, savedOf, type DraftTab, type Saved } from "./settingsModel";
import type { SettingsDeps } from "./settingsValues";

type Ev = { stopPropagation?: () => void } | undefined;
type AnchorEv = MouseEvent<HTMLElement>;

/** A segmented option's look (`Ec`). */
export const seg = (on: boolean) => ({ onStr: (on ? "true" : "false") as "true" | "false", bg: on ? "#FFFFFF" : "transparent", shadow: on ? "0 1px 2px rgba(17, 24, 39, 0.08)" : "none", weight: on ? 600 : 500 });
/** A switch's look (`Sc`). */
export const sw = (on: boolean) => ({ onStr: (on ? "true" : "false") as "true" | "false", swBg: on ? "#0091FF" : "#D1D5DB", swJustify: on ? "flex-end" : "flex-start" });

const COLOR_KEYS = Object.keys(TEAM_COLORS) as (keyof typeof TEAM_COLORS)[];
const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const DAY_SHORT = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const WEEK = [1, 2, 3, 4, 5, 6, 0];
/** Member avatar colours (`xf`), picked from the email. */
const AV_PAIRS = [
  ["#FCE7F3", "#9D174D"],
  ["#DCFCE7", "#166534"],
  ["#FEF3C7", "#92400E"],
  ["#EDE9FE", "#5B21B6"],
  ["#E0E7FF", "#3730A3"],
  ["#CCFBF1", "#115E59"],
] as const;
/** RolePickerMenu's options (`PE`). */
const ROLES = [
  ["manager", "Manager", "Can also create spaces and projects, share them and manage the team."],
  ["member", "Member", "Can see and manage tasks in all spaces and projects."],
  ["guest", "Guest", "Only sees projects shared with them."],
] as const;
type MemberRole = (typeof ROLES)[number][0];
const roleName = (r: string) => (r === "manager" ? "Manager" : r === "guest" ? "Guest" : "Member");
const rank = (r: string) => (r === "owner" ? 0 : r === "manager" ? 1 : r === "guest" ? 3 : 2);
const PHOTO_TYPES = ["image/png", "image/jpeg", "image/webp"];
const PHOTO_INVALID = "Choose a PNG, JPEG or WebP picture up to 2 MB.";
const PHOTO_FAILED = "The photo couldn't be uploaded. Check your connection and try again.";
/** "8h", "7h 30m"; "0h" when zero (`Be`). */
const dur = (mins: number) => formatDuration(Math.round(mins || 0)) || "0h";

/** A department row in the draft: `prev` is its name when the page loaded (null: added since). */
export type DeptRow = { name: string; color: string; prev: string | null };

/** Row keys for reordering (links.js statusRowKeys): name and colour, numbered when repeated. */
export function deptRowKeys(rows: { name: string; color: string }[]): string[] {
  const seen = new Map<string, number>();
  return rows.map((d) => {
    const k = JSON.stringify([d.name, d.color]);
    const i = seen.get(k) || 0;
    seen.set(k, i + 1);
    return `${k}:${i}`;
  });
}

/** The Departments tab's rows: the draft's, or the saved list (each keeping its own name as `prev`). */
export function deptRowsOf(saved: Saved, draft: Record<string, unknown> | undefined): DeptRow[] {
  const rows = draft?.depts as DeptRow[] | undefined;
  return (rows ?? saved.depts.map((d) => ({ name: d.name, color: d.color, prev: d.name }))).map((d) => ({ ...d }));
}

/** Someone on the team list (Members and roles): `key` names them (their email; their user id in a guest's list). */
type Mem = { key: string; email: string; name: string; role: Role; active: boolean; photo: string; title: string; me: boolean };

/** Hours a day from typed text: digits become a number (sprintRules.js setNumber). */
const numberOrText = (text: string) => (/^\d+$/.test(text.trim()) ? Number(text.trim()) : text.trim());

/** `map` with `id` set to `text` (undefined: without it), keys in order (sprintRules.js `put`). */
const put = (map: Record<string, string>, id: string, text: string | undefined) =>
  Object.fromEntries(
    Object.entries({ ...map, [id]: text })
      .filter((e): e is [string, string] => e[1] !== undefined)
      .sort(([a], [b]) => a.localeCompare(b)),
  );

export function workspaceValues(server: Snapshot, ui: UiState, deps: SettingsDeps, my: { ini: string; photo: string }) {
  const role = server.membership.role;
  const limited = role === "member" || role === "guest";
  const staff = !limited;
  const isOwner = role === "owner";
  const guestView = role === "guest";
  const sgUi = ui.sgUi;
  const menu = (ui.menu && typeof ui.menu === "object" && "type" in ui.menu ? ui.menu : null) as SettingsMenu | null;
  const saved = savedOf(server);
  const drafts = ui.settingsDrafts;
  const cur = (t: DraftTab): Saved => currentOf(saved, drafts, t);
  const view = () => deps.store.getView();
  const curNow = (t: DraftTab): Saved => {
    const s = view();
    return currentOf(savedOf(s.server), s.ui.settingsDrafts, t);
  };
  const edit = (t: DraftTab, patch: Record<string, unknown>) => {
    const s = view();
    deps.store.setUi({ settingsDrafts: editDraft(s.ui.settingsDrafts, t, patch, savedOf(s.server), s.server.membership.role) });
  };
  const setSg = (patch: Partial<SgUi>) => deps.store.setUi({ sgUi: { ...view().ui.sgUi, ...patch } });
  const setMenu = (m: SettingsMenu | null) => deps.store.setUi({ menu: m });
  const menuNow = () => {
    const m = view().ui.menu;
    return (m && typeof m === "object" && "type" in m ? m : null) as SettingsMenu | null;
  };
  /** Opens `m` from the clicked button, or closes it when it is the one open (`ch` / `zc`). */
  const toggleMenu = (m: SettingsMenu, same: (open: SettingsMenu) => boolean) => (e: AnchorEv) => {
    e.stopPropagation();
    const open = menuNow();
    if (open && same(open)) return setMenu(null);
    deps.setAnchor(e.currentTarget);
    setMenu(m);
  };
  const prefs: DateFormatPrefs = { dateFmt: saved.dateFmt, time24: saved.time24 };
  const companyName = saved.company || "Your workspace";

  // ---- General (`co`, Base:9752-9797) -------------------------------------
  const company = cur("company");
  const logo = fileUrl(company.coLogo);
  const coName = company.company.trim();
  const co = {
    name: company.company,
    web: company.coWeb,
    email: company.coEmail,
    addr: company.coAddr,
    set_name: (e: ChangeEvent<HTMLInputElement>) => edit("company", { company: e.target.value }),
    set_web: (e: ChangeEvent<HTMLInputElement>) => edit("company", { coWeb: e.target.value }),
    set_email: (e: ChangeEvent<HTMLInputElement>) => edit("company", { coEmail: e.target.value }),
    set_addr: (e: ChangeEvent<HTMLTextAreaElement>) => edit("company", { coAddr: e.target.value }),
    nameShow: coName || "Set agency name",
    ini: wordInitials(coName || "W"),
    sub: company.coWeb.trim() || "No website added",
    photo: logo,
    hasPhoto: !!logo,
    noPhoto: !logo,
    custom: !!company.coLogo,
    removePhoto: () => edit("company", { coLogo: "" }),
    upload: async (event: ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      event.target.value = "";
      if (!file || !/^image\//.test(file.type)) return;
      const id = await deps.uploadLogo(file);
      if (id) edit("company", { coLogo: id });
    },
  };

  // ---- Tasks (Base:10438-10494) -------------------------------------------
  const tasksSet = cur("tasks");
  const prios = PRIORITIES.map((p) => ({ id: p, label: p, color: PRIORITY_COLORS[p], ...seg(tasksSet.defPrio === p), pick: () => edit("tasks", { defPrio: p }) }));
  const levels = [1, 2, 3, 4, 5].map((n) => ({ label: String(n), ...seg(subtaskLevelLimit(tasksSet.subtaskLevels) === n), pick: () => edit("tasks", { subtaskLevels: n }) }));
  const gst = normalizeStatusList(server.workspace.statuses || DEFAULT_STATUSES).map((s) => ({
    id: s.id,
    name: s.name,
    color: s.color,
    groupLabel: STATUS_GROUPS.find((g) => g.id === statusGroupOf(s))?.label ?? "",
  }));
  const editGst = (e?: Ev) => {
    e?.stopPropagation?.();
    if (limited) return;
    deps.store.setUi({ menu: null, sed: openStatusEditor(view().server, { type: "workspace", id: "" }) });
  };
  const billable = { ...sw(!!tasksSet.billableDefault), toggle: () => isOwner && edit("tasks", { billableDefault: !curNow("tasks").billableDefault }) };

  // ---- Departments (Base:9798-10096) --------------------------------------
  const deptRows = deptRowsOf(saved, drafts.depts);
  const deptsNow = () => deptRowsOf(savedOf(view().server), view().ui.settingsDrafts.depts);
  const setDepts = (rows: DeptRow[]) => edit("depts", { depts: rows });
  const tasks = Object.values(server.tasks);
  /** Tasks tagged with the row's department (as saved: a renamed one's tasks follow it on Save). */
  const deptCount = (d: DeptRow) => tasks.filter((t) => t.dept === (d.prev ?? d.name)).length;
  const newDeptColor = (rows: DeptRow[], picked: string) => picked || COLOR_KEYS[rows.length % COLOR_KEYS.length];
  const addDept = () => {
    const s = view();
    const name = s.ui.sgUi.newDept.trim();
    if (!name) return;
    const rows = deptsNow();
    setDepts([...rows, { name, color: newDeptColor(rows, s.ui.sgUi.newDeptCol), prev: null }]);
    setSg({ newDept: "", newDeptCol: "" });
  };
  const keys = deptRowKeys(deptRows);
  const dmenu = menu && (menu.type === "dmenu" || (menu.type === "dcolor" && menu.tgt === "dept")) ? menu : null;
  const dmRow = dmenu && typeof (dmenu as { ix: unknown }).ix === "number" ? deptRows[(dmenu as { ix: number }).ix] : undefined;
  const dmCount = dmRow ? deptCount(dmRow) : 0;
  const newDeptPal = deptColors(newDeptColor(deptRows, sgUi.newDeptCol));
  const dl = deptRows.map((d, i) => {
    const pal = deptColors(d.color);
    const n = deptCount(d);
    return {
      sortId: keys[i],
      ix: String(i),
      name: d.name,
      bg: pal[0],
      dot: pal[2],
      count: n + (n === 1 ? " task" : " tasks"),
      moreBg: menu?.type === "dmenu" && menu.ix === i ? "#F3F4F6" : "transparent",
      openMenu: toggleMenu({ type: "dmenu", ix: i }, (m) => m.type === "dmenu" && m.ix === i),
      openColor: toggleMenu({ type: "dcolor", tgt: "dept", ix: i }, (m) => m.type === "dcolor" && m.tgt === "dept" && m.ix === i),
      rename: (e: ChangeEvent<HTMLInputElement>) => {
        const rows = deptsNow();
        if (!rows[i]) return;
        rows[i].name = e.target.value;
        setDepts(rows);
      },
      // An emptied name becomes "Department <n>" (`fix`).
      fix: () => {
        const rows = deptsNow();
        if (!rows[i] || rows[i].name.trim()) return;
        rows[i].name = "Department " + (i + 1);
        setDepts(rows);
      },
    };
  });

  // ---- The colour picker (DepartmentColorPicker, `mh` / `uN`) --------------
  const teamsSet = cur("team");
  const dcMenu = menu?.type === "dcolor" ? menu : null;
  const colorOf = (m: SettingsMenu | null): string => {
    if (!m || m.type !== "dcolor") return "";
    if (m.tgt === "team") return m.id === "default" ? teamsSet.defTeamColor || "blue" : (teamsSet.teams.find((t) => t.id === m.id)?.color ?? "");
    return m.ix === "new" ? newDeptColor(deptRows, sgUi.newDeptCol) : (deptRows[m.ix]?.color ?? "");
  };
  const teamsNow = (): Team[] => curNow("team").teams.map((t) => ({ ...t, members: [...t.members] }));
  /** Renames or recolours a team; the default team's name and colour are their own keys (`gh`). */
  const patchTeam = (id: string, patch: { name?: string; color?: string }) => {
    if (id === "default") {
      if (patch.name !== undefined) edit("team", { defTeamName: patch.name });
      if (patch.color !== undefined) edit("team", { defTeamColor: patch.color });
      return;
    }
    edit("team", { teams: teamsNow().map((t) => (t.id === id ? { ...t, ...patch } : t)) });
  };
  const applyColor = (m: SettingsMenu | null, color: string) => {
    if (!m || m.type !== "dcolor") return;
    if (m.tgt === "team") return patchTeam(m.id, { color });
    if (m.ix === "new") return setSg({ newDeptCol: color });
    const rows = deptsNow();
    if (!rows[m.ix]) return;
    rows[m.ix].color = color;
    setDepts(rows);
  };
  const dcColor = colorOf(dcMenu);
  const dcSw = COLOR_KEYS.map((k) => {
    const on = dcColor === k;
    return {
      id: k,
      name: k.charAt(0).toUpperCase() + k.slice(1),
      hex: TEAM_COLORS[k][2],
      on,
      onStr: (on ? "true" : "false") as "true" | "false",
      ring: on ? TEAM_COLORS[k][2] : "transparent",
      pick: () => {
        applyColor(menuNow(), k);
        setMenu(null);
      },
    };
  });

  // ---- Work schedule (Base:9036-9111, 10241-10420) --------------------------
  const work = cur("work");
  const sched = workScheduleOf(work);
  const ut = work.workDays.length ? work.workDays : [1, 2, 3, 4, 5];
  const day = workdayMinutes(sched);
  const dayWork = (d: number) => (ut.includes(d) ? Math.max(0, day - breakMinutesFor(sched, d)) : 0);
  const perDay = ut.map(dayWork);
  const least = Math.min(...perDay);
  const most = Math.max(...perDay);
  const week = ut.reduce((a, d) => a + dayWork(d), 0);
  const weekWithBreaks = day * ut.length;
  const brk = breakMinutesFor(sched, undefined);
  const pickedBreakDays = (work.breakDays || []).filter((d) => ut.includes(d));
  const schedErr = validateWorkSchedule(work);
  const tmenu = menu?.type === "sgtime" ? menu : null;
  const timeField = (key: "workStart" | "workEnd") => ({
    label: formatTime(work[key], prefs),
    border: tmenu?.key === key ? "#0091FF" : "#E5E7EB",
    open: (e: AnchorEv) => {
      toggleMenu({ type: "sgtime", key }, (m) => m.type === "sgtime" && m.key === key)(e);
      // Opens on the chosen time.
      setTimeout(() => {
        const el = document.querySelector<HTMLElement>('[data-sgtime] [aria-selected="true"]');
        if (el?.parentElement) el.parentElement.scrollTop = Math.max(0, el.offsetTop - 100);
      }, 0);
    },
  });
  const dayButton = (d: number, on: boolean, offFg: string, pick: () => void) => ({
    id: String(d),
    label: DAY_SHORT[d],
    full: DAY_NAMES[d],
    onStr: (on ? "true" : "false") as "true" | "false",
    bg: on ? "#E6F4FF" : "#FFFFFF",
    fg: on ? "#0060AD" : offFg,
    border: on ? "#B3DBFF" : "#E5E7EB",
    weight: on ? 600 : 500,
    pick,
  });
  const wdays = WEEK.map((d) =>
    dayButton(d, ut.includes(d), "#9CA3AF", () => {
      const list = [...(curNow("work").workDays.length ? curNow("work").workDays : [1, 2, 3, 4, 5])];
      const at = list.indexOf(d);
      if (at >= 0) {
        // The last working day can't be turned off.
        if (list.length === 1) return;
        list.splice(at, 1);
      } else list.push(d);
      edit("work", { workDays: list });
    }),
  );
  const off = WEEK.filter((d) => !ut.includes(d)).map((d) => DAY_NAMES[d]);
  const brPick = WEEK.filter((d) => ut.includes(d)).map((d) =>
    dayButton(d, (work.breakDays || []).includes(d), "#6B7280", () => {
      const list = [...(curNow("work").breakDays || [])];
      const at = list.indexOf(d);
      if (at >= 0) list.splice(at, 1);
      else list.push(d);
      edit("work", { breakDays: list });
    }),
  );
  const brDays = WEEK.filter((d) => ut.includes(d) && (work.breakDays || []).includes(d)).map((d) => {
    const mins = breakMinutesFor(sched, d);
    return {
      id: String(d),
      day: DAY_NAMES[d],
      duration: work.breaks?.[d]?.duration ?? (work.breaks?.[d] ? formatDuration(mins) : (work.breakDuration ?? formatDuration(mins))),
      setDuration: (e: ChangeEvent<HTMLInputElement>) => edit("work", { breaks: { ...(curNow("work").breaks || {}), [d]: { duration: e.target.value } } }),
      cap: mins ? dur(mins) + " break" : "No break",
    };
  });
  const tpItems = tmenu
    ? Array.from({ length: 48 }, (_, i) => {
        const t = `${i < 20 ? "0" : ""}${Math.floor(i / 2)}:${i % 2 ? "30" : "00"}`;
        const sel = work[tmenu.key] === t;
        return {
          id: t,
          label: formatTime(t, prefs),
          selStr: (sel ? "true" : "false") as "true" | "false",
          bg: sel ? "#F0F7FF" : "transparent",
          fg: sel ? "#0060AD" : "#111827",
          weight: sel ? 600 : 400,
          pick: () => {
            edit("work", { [tmenu.key]: t });
            setMenu(null);
          },
        };
      })
    : [];

  // ---- Sprints (sprintRules.js sprintRulesVals) -----------------------------
  const sp = cur("sprints");
  const partHours = sp.workHours || {};
  const fullHours = sp.fullHours || {};
  // Full time follows the saved Work schedule ("8h", or "7h – 8h" when breaks differ by day).
  const savedSched = workScheduleOf(saved);
  const savedDays = saved.workDays.length ? saved.workDays : [1, 2, 3, 4, 5];
  const fullDays = savedDays.map((d) => Math.max(0, workdayMinutes(savedSched) - breakMinutesFor(savedSched, d)));
  const fullLeast = formatDuration(Math.min(...fullDays)) || "0h";
  const fullMost = formatDuration(Math.max(...fullDays)) || "0h";
  const fullTime = fullLeast === fullMost ? fullMost : `${fullLeast} – ${fullMost}`;
  const setHours = (id: string, part: string | undefined, full: string | undefined) => {
    const now = curNow("sprints");
    edit("sprints", { workHours: put(now.workHours || {}, id, part), fullHours: put(now.fullHours || {}, id, full) });
  };
  const sprints = {
    days: String(sp.sprintDays ?? ""),
    daysBad: !validSprintDays(sp.sprintDays),
    setDays: (e: ChangeEvent<HTMLInputElement>) => edit("sprints", { sprintDays: numberOrText(e.target.value) }),
    planMin: String(sp.planMin ?? ""),
    planMax: String(sp.planMax ?? ""),
    planBad: !validPlanLimits(sp.planMin, sp.planMax),
    setPlanMin: (e: ChangeEvent<HTMLInputElement>) => edit("sprints", { planMin: numberOrText(e.target.value) }),
    setPlanMax: (e: ChangeEvent<HTMLInputElement>) => edit("sprints", { planMax: numberOrText(e.target.value) }),
    error: sprintRulesError(sp),
    people: server.people
      .map((p) => {
        const part = p.id in partHours;
        const text = part ? partHours[p.id] : (fullHours[p.id] ?? fullTime);
        const own = part || p.id in fullHours;
        const name = p.name || p.email || "";
        return {
          uid: p.id,
          name,
          ini: wordInitials(name),
          photo: p.image || "",
          part,
          hours: text,
          bad: own && dayMinutes(text) === null,
          setType: (type: string) => setHours(p.id, type === "part" ? "4h" : undefined, undefined),
          // Full time with the Work schedule's hours follows it (also when it changes).
          setHours: (e: ChangeEvent<HTMLInputElement>) => {
            const typed = e.target.value;
            if (part) setHours(p.id, typed, undefined);
            else setHours(p.id, undefined, typed === fullTime ? undefined : typed);
          },
          // Leaving it empty goes back to the usual hours.
          fillHours: () => {
            if (!text.trim()) setHours(p.id, part ? "4h" : undefined, undefined);
          },
        };
      })
      .sort((a, b) => a.name.localeCompare(b.name)),
  };

  // ---- Team and roles (Base:8764-8995, 9196-9749) ---------------------------
  const ownerId = server.workspace.ownerId;
  const owner = server.people.find((p) => p.id === ownerId);
  const ownerEmail = (owner?.email ?? "").toLowerCase();
  const display = (m: Mem) => m.name.trim() || m.email;
  const byRank = (a: Mem, b: Mem) => rank(a.role) - rank(b.role) || display(a).toLowerCase().localeCompare(display(b).toLowerCase());
  const memberRows: Mem[] = [
    ...server.people
      .filter((p) => p.id !== ownerId)
      .map((p) => ({ key: guestView ? p.id : (p.email ?? p.id), email: p.email ?? "", name: p.name, role: p.role, active: true, photo: p.image ?? "", title: p.title ?? "", me: p.id === server.me.id })),
    ...server.invites.map((i) => ({ key: i.email, email: i.email, name: i.name, role: i.role, active: false, photo: "", title: i.title, me: false })),
  ].sort(byRank);
  const ownerMem: Mem | null = owner
    ? { key: guestView ? owner.id : (owner.email ?? owner.id), email: owner.email ?? "", name: owner.name, role: "owner", active: true, photo: owner.image ?? "", title: owner.title ?? "", me: owner.id === server.me.id }
    : null;
  /** Everyone, owner first (`El`): the default team, and who a team can have. */
  const everyone: Mem[] = [...(ownerMem ? [ownerMem] : []), ...memberRows];
  const pair = (m: Mem) => AV_PAIRS[((m.email || m.key).charCodeAt(0) + (m.email || m.key).length) % AV_PAIRS.length];
  /** A person as a team list shows them (`fh`). */
  const personOf = (m: Mem) => {
    const name = m.name.trim();
    const photo = m.me ? my.photo : m.active ? m.photo : "";
    return {
      id: m.key,
      main: m.me ? name || "You" : name || (guestView ? "Teammate" : m.email),
      role: m.title.trim() || (m.role === "owner" ? "Owner" : roleName(m.role)),
      ini: m.me ? my.ini : name ? wordInitials(name) : (m.email || "?").charAt(0).toUpperCase(),
      photo,
      hasPhoto: !!photo,
      noPhoto: !photo,
      avBg: m.me ? "#DBEAFE" : !m.active ? "#F3F4F6" : pair(m)[0],
      avFg: m.me ? "#1E40AF" : !m.active ? "#6B7280" : pair(m)[1],
    };
  };
  const tmTab = sgUi.tmTab;
  const teamCount = teamsSet.teams.length + 1;
  const tmTabs = (
    [
      ["members", "Members and roles", everyone.length],
      ["teams", "Teams", teamCount],
    ] as const
  ).map(([id, label, count]) => {
    const on = tmTab === id;
    return {
      id,
      label,
      count,
      onStr: (on ? "true" : "false") as "true" | "false",
      line: on ? "#0091FF" : "transparent",
      fg: on ? "#111827" : "#6B7280",
      weight: on ? 600 : 500,
      cBg: on ? "#E6F4FF" : "#F3F4F6",
      cFg: on ? "#0060AD" : "#6B7280",
      pick: () => deps.store.setUi({ sgUi: { ...view().ui.sgUi, tmTab: id }, menu: null }),
    };
  });
  const rowOf = (key: string) => memberRows.find((m) => m.key === key);
  const mmenu = menu && (menu.type === "memmenu" || menu.type === "rolepick") ? menu : null;
  const tmOwnerName = (owner?.name ?? "").trim();
  const tmOwner = {
    main: tmOwnerName || "You",
    sub: guestView ? "" : (owner?.email ?? ""),
    hasSub: !guestView,
    ini: wordInitials(tmOwnerName || "Owner"),
    photo: owner?.image || "",
    hasPhoto: !!owner?.image,
    noPhoto: !owner?.image,
    avBg: "#DBEAFE",
    avFg: "#1E40AF",
    stLabel: "Joined",
    stBg: "#ECFDF3",
    stFg: "#067647",
    stDot: "#12B76A",
  };
  const tmRows = memberRows.map((m) => {
    const name = m.name.trim();
    const photo = m.active ? (m.me ? my.photo : m.photo) : "";
    return {
      id: m.key,
      rowCls: staff ? "" : "zt-ro zt-rolero",
      email: guestView ? name || "Teammate" : m.email,
      main: name || (guestView ? "Teammate" : m.email),
      sub: name && !guestView ? m.email : "",
      hasSub: !!name && !guestView,
      ini: name ? wordInitials(name) : (m.email || "?").charAt(0).toUpperCase(),
      photo,
      hasPhoto: !!photo,
      noPhoto: !photo,
      avBg: m.active ? pair(m)[0] : "#F3F4F6",
      avFg: m.active ? pair(m)[1] : "#6B7280",
      stLabel: m.active ? "Joined" : "Not joined yet",
      stBg: m.active ? "#ECFDF3" : "#F3F4F6",
      stFg: m.active ? "#067647" : "#4B5563",
      stDot: m.active ? "#12B76A" : "#9CA3AF",
      roleLabel: roleName(m.role),
      roleBorder: mmenu?.type === "rolepick" && mmenu.key === m.key ? "#0091FF" : "#E5E7EB",
      moreBg: mmenu?.type === "memmenu" && mmenu.key === m.key ? "#F3F4F6" : "transparent",
      openRole: (e: AnchorEv) => (staff ? toggleMenu({ type: "rolepick", key: m.key }, (o) => o.type === "rolepick" && o.key === m.key)(e) : e.stopPropagation()),
      openMenu: (e: AnchorEv) => (staff ? toggleMenu({ type: "memmenu", key: m.key }, (o) => o.type === "memmenu" && o.key === m.key)(e) : e.stopPropagation()),
    };
  });
  /** The invite row (`nN`): a valid email not on the list yet, invited at once with the picked role. */
  const tmAdd = () => {
    if (!staff) return;
    const s = view();
    const email = s.ui.sgUi.tmNew.trim().toLowerCase();
    if (!email) return;
    if (!EMAIL_RE.test(email)) return setSg({ tmErr: "Enter a valid email address." });
    if (email === ownerEmail || memberRows.some((m) => m.email.toLowerCase() === email)) return setSg({ tmErr: "This email is already on the list." });
    void deps.store.mutate(memberMutation("member.invite", { email, role: s.ui.sgUi.tmRole }));
    setSg({ tmNew: "", tmErr: "" });
  };
  const tmNewOn = !!sgUi.tmNew.trim();
  const rpRole = mmenu?.type === "rolepick" ? (mmenu.key === "new" ? sgUi.tmRole : (rowOf(mmenu.key)?.role ?? "")) : "";
  const rpItems = ROLES.map(([id, label, desc]) => {
    const on = rpRole === id;
    return {
      id,
      label,
      desc,
      on,
      selStr: (on ? "true" : "false") as "true" | "false",
      pick: () => {
        const m = menuNow();
        if (!staff || m?.type !== "rolepick") return;
        if (m.key === "new") {
          deps.store.setUi({ sgUi: { ...view().ui.sgUi, tmRole: id as MemberRole }, menu: null });
          return;
        }
        const row = rowOf(m.key);
        if (row && row.role !== id) void deps.store.mutate(memberMutation("member.setRole", { email: row.email, role: id }));
        setMenu(null);
      },
    };
  });
  const mmRow = mmenu?.type === "memmenu" ? rowOf(mmenu.key) : undefined;

  // Teams.
  const defTeamName = teamsSet.defTeamName.trim() || ((saved.company || "").trim() || "Workspace") + " team";
  const tmenuTeam = menu && (menu.type === "teammenu" || menu.type === "teampick") ? menu : null;
  const allTeams: (Team & { isDefault?: boolean })[] = [{ id: "default", name: defTeamName, color: teamsSet.defTeamColor || "blue", members: everyone.map((m) => m.key), isDefault: true }, ...teamsSet.teams];
  /** The draft's photo changes without `id`'s. */
  const photosWithout = (id: string) => Object.fromEntries(Object.entries(draftPhotos(view().ui.settingsDrafts)).filter(([k]) => k !== id));
  /** Drafts a team's photo ("": none); back at the saved one, it leaves the draft. */
  const setTeamPhoto = (id: string, file: string) => {
    const rest = photosWithout(id);
    edit("team", { teamPhotos: file === (savedOf(view().server).teamPhotos?.[id] ?? "") ? rest : { ...rest, [id]: file } });
  };
  const setUpload = (id: string, busy: boolean, error: string) => setSg({ teamUploads: { ...view().ui.sgUi.teamUploads, [id]: { busy, error } } });
  const uploadTeamPhoto = async (id: string, file: File | undefined) => {
    if (!file || !staff || view().ui.sgUi.teamUploads[id]?.busy) return;
    if (!PHOTO_TYPES.includes(file.type) || file.size > PICTURE_LIMIT) return setUpload(id, false, PHOTO_INVALID);
    setUpload(id, true, "");
    const fileId = await deps.uploadTeamPhoto(file);
    setUpload(id, false, fileId ? "" : fileId === null ? PHOTO_FAILED : PHOTO_INVALID);
    // The team may have been deleted meanwhile.
    if (fileId && (id === "default" || teamsNow().some((x) => x.id === id))) setTeamPhoto(id, fileId);
  };
  const teamRows = allTeams.map((t) => {
    const pal = deptColors(t.color);
    const photo = fileUrl(teamsSet.teamPhotos[t.id] ?? "");
    const upload = sgUi.teamUploads[t.id];
    const people = everyone.filter((m) => t.members.includes(m.key));
    const open = sgUi.teamOpen === t.id;
    const editing = sgUi.teamEdit === t.id;
    const name = t.name || "";
    return {
      id: t.id,
      name,
      isDefault: !!t.isDefault,
      bg: pal[0],
      fg: pal[1],
      ini: (name.trim() || "T").charAt(0).toUpperCase(),
      photo,
      hasPhoto: !!photo,
      noPhoto: !photo,
      canPhoto: staff,
      photoBusy: !!upload?.busy,
      photoError: upload?.error ?? "",
      upload: (event: ChangeEvent<HTMLInputElement>) => {
        const file = event.target.files?.[0];
        event.target.value = "";
        return uploadTeamPhoto(t.id, file);
      },
      removePhoto: () => {
        setUpload(t.id, false, "");
        setTeamPhoto(t.id, "");
      },
      countLabel: people.length + (people.length === 1 ? " member" : " members"),
      stack: people.slice(0, 4).map(personOf),
      hasMore: people.length > 4,
      more: "+" + (people.length - 4),
      open,
      openStr: (open ? "true" : "false") as "true" | "false",
      chev: open ? "90deg" : "0deg",
      editing,
      notEditing: !editing,
      moreBg: tmenuTeam?.type === "teammenu" && tmenuTeam.id === t.id ? "#F3F4F6" : "transparent",
      toggle: (e?: { target?: EventTarget | null }) => {
        const el = e?.target as Element | null | undefined;
        if (el?.closest?.("button, input")) return;
        deps.store.setUi({ sgUi: { ...view().ui.sgUi, teamOpen: view().ui.sgUi.teamOpen === t.id ? null : t.id }, menu: null });
      },
      rename: (e: ChangeEvent<HTMLInputElement>) => patchTeam(t.id, { name: e.target.value }),
      // An emptied team name becomes "Untitled team"; the default team's falls back to "<Company> team".
      doneEdit: () => {
        if (t.id !== "default" && !(teamsNow().find((x) => x.id === t.id)?.name ?? "").trim()) patchTeam(t.id, { name: "Untitled team" });
        setSg({ teamEdit: null });
      },
      editKey: (e: KeyboardEvent<HTMLInputElement>) => {
        e.stopPropagation();
        if (e.key === "Enter" || e.key === "Escape") {
          e.preventDefault();
          e.currentTarget.blur();
        }
      },
      // Members and guests can't change teams: no menu (feature-inventory B2 §5.7 open decision).
      openMenu: (e: AnchorEv) => (staff ? toggleMenu({ type: "teammenu", id: t.id }, (m) => m.type === "teammenu" && m.id === t.id)(e) : e.stopPropagation()),
      people: people.map((m) => ({
        ...personOf(m),
        canRemove: !t.isDefault && staff,
        remove: (e: Ev) => {
          e?.stopPropagation?.();
          edit("team", { teams: teamsNow().map((x) => (x.id === t.id ? { ...x, members: x.members.filter((k) => k !== m.key) } : x)) });
        },
      })),
      empty: !people.length,
      canAdd: !t.isDefault && staff,
      openAdd: (e: AnchorEv) => {
        e.stopPropagation();
        const m = menuNow();
        if (m?.type === "teampick" && m.id === t.id) return setMenu(null);
        deps.setAnchor(e.currentTarget);
        deps.store.setUi({ menu: { type: "teampick", id: t.id }, sgUi: { ...view().ui.sgUi, pkQ: "" } });
      },
    };
  });
  const addTeam = () => {
    const name = view().ui.sgUi.newTeam.trim();
    if (!name || !staff) return;
    const list = teamsNow();
    const id = createId();
    list.push({ id, name, color: COLOR_KEYS[(list.length + 3) % COLOR_KEYS.length], members: [] });
    edit("team", { teams: list });
    setSg({ newTeam: "", teamOpen: id });
  };
  const tmmTeam = tmenuTeam ? allTeams.find((t) => t.id === tmenuTeam.id) : undefined;
  const pickQ = sgUi.pkQ.trim().toLowerCase();
  const pickTeam = tmenuTeam?.type === "teampick" ? teamsSet.teams.find((t) => t.id === tmenuTeam.id) : undefined;
  const matches = (m: Mem) => !pickQ || display(m).toLowerCase().includes(pickQ) || m.email.indexOf(pickQ) >= 0;
  const tpkItems = pickTeam
    ? everyone.filter(matches).map((m) => {
        const on = pickTeam.members.includes(m.key);
        return {
          ...personOf(m),
          on,
          onStr: (on ? "true" : "false") as "true" | "false",
          boxBg: on ? "#0091FF" : "#FFFFFF",
          boxBorder: on ? "#0091FF" : "#D1D5DB",
          toggle: () =>
            edit("team", {
              teams: teamsNow().map((x) => (x.id === pickTeam.id ? { ...x, members: x.members.includes(m.key) ? x.members.filter((k) => k !== m.key) : [...x.members, m.key] } : x)),
            }),
        };
      })
    : [];
  const focusLater = (selector: string) =>
    setTimeout(() => {
      const el = document.querySelector<HTMLInputElement>(selector);
      el?.focus();
      el?.select();
    }, 0);

  return {
    roOwner: !isOwner,
    roMgr: limited,
    roTeam: !staff,
    tmRoCls: staff ? "" : "zt-ro",
    companyName,
    anchor: deps.anchor,
    closeMenus: () => {
      if (menuNow()) setMenu(null);
    },
    // General.
    co,
    // Tasks.
    prios,
    levels,
    gst,
    editGst,
    billable,
    // Departments.
    dl,
    departmentSortOff: limited,
    reorderDepartments: (from: string, to: string) => {
      const rows = deptsNow();
      const k = deptRowKeys(rows);
      const next = moveItem(k, from, to);
      if (next === k) return;
      setDepts(next.map((x) => rows[k.indexOf(x)]));
      setMenu(null);
    },
    newDeptPal: { bg: newDeptPal[0], dot: newDeptPal[2] },
    openNewDeptColor: toggleMenu({ type: "dcolor", tgt: "dept", ix: "new" }, (m) => m.type === "dcolor" && m.tgt === "dept" && m.ix === "new"),
    newDept: sgUi.newDept,
    setNewDept: (e: ChangeEvent<HTMLInputElement>) => setSg({ newDept: e.target.value }),
    newDeptKey: (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      addDept();
    },
    addDept,
    addDeptOff: !sgUi.newDept.trim(),
    addDeptBg: sgUi.newDept.trim() ? "#0070C9" : "#99C9F0",
    addDeptCur: sgUi.newDept.trim() ? "pointer" : "default",
    dmOpen: menu?.type === "dmenu",
    dmMain: menu?.type === "dmenu" && !menu.confirm,
    dmConfirm: menu?.type === "dmenu" && !!menu.confirm,
    dmName: menu?.type === "dmenu" ? (dmRow?.name ?? "") : "",
    dmNote: !dmRow ? "" : dmCount ? dmCount + (dmCount === 1 ? " task" : " tasks") + " will have no department. You can set a new one on each task." : "No tasks use this department.",
    dmEdit: () => {
      const m = menuNow();
      if (m?.type !== "dmenu") return;
      setMenu(null);
      focusLater(`[data-dname="${m.ix}"]`);
    },
    dmColor: () => {
      const m = menuNow();
      if (m?.type === "dmenu") setMenu({ type: "dcolor", tgt: "dept", ix: m.ix });
    },
    dmAskDel: () => {
      const m = menuNow();
      if (m?.type === "dmenu") setMenu({ ...m, confirm: true });
    },
    dmCancel: () => setMenu(null),
    dmDelete: () => {
      const m = menuNow();
      if (m?.type !== "dmenu") return;
      const rows = deptsNow();
      if (rows[m.ix]) {
        rows.splice(m.ix, 1);
        setDepts(rows);
      }
      setMenu(null);
    },
    // The colour picker.
    dcOpen: !!dcMenu,
    dcSw,
    dcHex: /^#[0-9a-f]{6}$/i.test(dcColor) ? dcColor : (TEAM_COLORS[dcColor as keyof typeof TEAM_COLORS] ?? TEAM_COLORS.gray)[2],
    dcIsCustom: /^#/.test(dcColor),
    dcCustom: (e: ChangeEvent<HTMLInputElement>) => applyColor(menuNow(), e.target.value),
    // Work schedule.
    wdays,
    offText: off.length ? "Weekend: " + off.join(" and ").replace(/ and (?=.* and )/g, ", ") : "No weekend days.",
    tf: { ws: timeField("workStart"), we: timeField("workEnd") },
    dayCap: least === most ? dur(most) : dur(least) + " – " + dur(most),
    weekCap: dur(week),
    // Working hours here; Workload and Team count the break as well.
    capTip: weekWithBreaks > week ? "Working hours. Workload counts the break too: " + dur(day) + " a day, " + dur(weekWithBreaks) + " a week." : "",
    breakDuration: work.breakDuration ?? formatDuration(brk),
    setBreakDuration: (e: ChangeEvent<HTMLInputElement>) => edit("work", { breakDuration: e.target.value }),
    brLen: brk ? dur(brk) + " break" : "No break",
    brShown: sgUi.brShow || !!pickedBreakDays.length,
    brNotShown: !sgUi.brShow && !pickedBreakDays.length,
    brNoDays: !pickedBreakDays.length,
    brShow: () => setSg({ brShow: true }),
    brHide: () => setSg({ brShow: false }),
    brPick,
    brDays,
    schedErr: !!schedErr,
    schedErrText: schedErr,
    tpOpen: !!tmenu,
    tpItems,
    // Sprints.
    sprints,
    // Team and roles.
    tmTabs,
    tmMembersTab: tmTab === "members",
    tmTeamsTab: tmTab === "teams",
    tmOwner,
    ownerPad: staff ? "13px" : "1px",
    tmRows,
    tmNewRoleCls: staff ? "" : "zt-rolero",
    tmNewRole: {
      roleLabel: roleName(staff ? sgUi.tmRole : "member"),
      roleBorder: mmenu?.type === "rolepick" && mmenu.key === "new" ? "#0091FF" : "#E5E7EB",
      openRole: toggleMenu({ type: "rolepick", key: "new" }, (m) => m.type === "rolepick" && m.key === "new"),
    },
    tmNew: sgUi.tmNew,
    tmSetNew: (e: ChangeEvent<HTMLInputElement>) => setSg({ tmNew: e.target.value, tmErr: "" }),
    tmKey: (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      tmAdd();
    },
    tmAdd,
    tmErr: !!sgUi.tmErr,
    tmErrText: sgUi.tmErr,
    tmInBorder: sgUi.tmErr ? "#F04438" : "#E5E7EB",
    tmAddOff: !staff || !tmNewOn,
    tmAddBg: tmNewOn ? "#0070C9" : "#99C9F0",
    tmAddCur: tmNewOn ? "pointer" : "default",
    rpOpen: mmenu?.type === "rolepick",
    rpItems,
    mmOpen: mmenu?.type === "memmenu",
    mmMain: mmenu?.type === "memmenu" && !mmenu.confirm,
    mmConfirm: mmenu?.type === "memmenu" && !!mmenu.confirm,
    mmInvited: !!mmRow && !mmRow.active,
    mmResendLabel: mmenu?.type === "memmenu" && mmenu.sent ? "Link copied" : "Copy sign-in link",
    // The app's address: an invited person signs in there with Google (no invite token, security.md F22).
    mmResend: () => {
      const m = menuNow();
      if (!staff || m?.type !== "memmenu") return;
      deps.copyText(deps.origin);
      setMenu({ ...m, sent: true });
      setTimeout(() => {
        const now = menuNow();
        if (now?.type === "memmenu" && now.sent) setMenu(null);
      }, 900);
    },
    mmName: mmRow ? mmRow.name.trim() || mmRow.email : "",
    mmAskRemove: () => {
      const m = menuNow();
      if (m?.type === "memmenu") setMenu({ ...m, confirm: true });
    },
    mmCancel: () => setMenu(null),
    mmRemove: () => {
      const m = menuNow();
      const row = m?.type === "memmenu" ? rowOf(m.key) : undefined;
      if (staff && row) void deps.store.mutate(memberMutation("member.remove", { email: row.email }));
      setMenu(null);
    },
    teamRows,
    newTeam: sgUi.newTeam,
    setNewTeam: (e: ChangeEvent<HTMLInputElement>) => setSg({ newTeam: e.target.value }),
    newTeamKey: (e: KeyboardEvent<HTMLInputElement>) => {
      if (e.key !== "Enter") return;
      e.preventDefault();
      addTeam();
    },
    addTeam,
    addTeamOff: !sgUi.newTeam.trim(),
    addTeamBg: sgUi.newTeam.trim() ? "#0070C9" : "#99C9F0",
    addTeamCur: sgUi.newTeam.trim() ? "pointer" : "default",
    tmmOpen: tmenuTeam?.type === "teammenu",
    tmmMain: tmenuTeam?.type === "teammenu" && !tmenuTeam.confirm,
    tmmConfirm: tmenuTeam?.type === "teammenu" && !!tmenuTeam.confirm,
    tmmCanDel: !!tmenuTeam && tmenuTeam.id !== "default",
    tmmName: tmmTeam?.name ?? "",
    tmmEdit: () => {
      const m = menuNow();
      if (m?.type !== "teammenu") return;
      deps.store.setUi({ menu: null, sgUi: { ...view().ui.sgUi, teamEdit: m.id } });
      focusLater(`[data-tname="${m.id}"]`);
    },
    tmmColor: () => {
      const m = menuNow();
      if (m?.type === "teammenu") setMenu({ type: "dcolor", tgt: "team", id: m.id });
    },
    tmmAskDel: () => {
      const m = menuNow();
      if (m?.type === "teammenu") setMenu({ ...m, confirm: true });
    },
    tmmCancel: () => setMenu(null),
    tmmDelete: () => {
      const m = menuNow();
      if (m?.type === "teammenu" && m.id !== "default") edit("team", { teams: teamsNow().filter((t) => t.id !== m.id), teamPhotos: photosWithout(m.id) });
      setMenu(null);
    },
    tpkOpen: tmenuTeam?.type === "teampick",
    tpkQ: sgUi.pkQ,
    tpkSetQ: (e: ChangeEvent<HTMLInputElement>) => setSg({ pkQ: e.target.value }),
    tpkItems,
    tpkNone: !!pickQ && !everyone.some(matches),
  };
}

export type WorkspaceVals = ReturnType<typeof workspaceValues>;
