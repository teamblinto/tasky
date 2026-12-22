// View values for Create task (`ct`, TMB:6457-6741 + TM:1790-1802), its
// project menu, the date picker (`dp`, TMB:1189-1790, opened by `qi`,
// TMB:807-850) and the link card menu (`lkm`, TMB:2958-3050), under the
// prototype's names. The Create task draft and the "_mtnew" inline-add
// draft live in UI state until created (docs/differences.md #19); a real
// task's dates go through taskActs (the store's optimistic queue).
import type { ChangeEvent, KeyboardEvent, MouseEvent } from "react";
import { dateOrder, formatDate, formatTime } from "@/lib/dateFormat";
import { keepStartBeforeDue, monthGrid, shiftMonth, TIME_SLOTS } from "@/lib/dates";
import { fileSizeLabel } from "@/lib/files";
import { createId } from "@/lib/ids";
import { linkCard, linkUrl } from "@/lib/links";
import {
  addMonthsIso,
  FREQ_PATCH,
  REPEAT_DEFAULT,
  repeatDraft,
  repeatFreq,
  repeatLong,
  repeatShort,
  repeatToSave,
  type RepeatDraft,
  type RepeatFreq,
} from "@/lib/repeat";
import { groupScopeKey, statusGroups, type TaskContext } from "@/lib/selectors/tasks";
import { isOpenSprint, PRIORITIES, type Priority } from "@/lib/tasks";
import { sprintsOf } from "@/lib/sprints";
import type { TaskArgs, TaskPatch } from "@/lib/taskMutations";
import type { Snapshot } from "@/server/snapshot";
import { PRIORITY_COLORS } from "@/ui/palette";
import type { CtDraft, DpState, TaskMenu, UiState } from "@/ui/shell/viewModel";
import { pendingFiles } from "@/ui/files";
import { undoText } from "@/lib/trash";
import { offerUndo } from "@/ui/shell/undo";
import type { TaskDeps } from "./taskValues";
import type { EstimateFields } from "@/lib/estimates";

type Ev = { stopPropagation?: () => void; preventDefault?: () => void } | undefined | null;
const stop = (e: Ev) => e?.stopPropagation?.();
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** The fields a date picker reads and writes. */
type Dates = { start: string; due: string; startTime: string; time: string; repeat: Record<string, unknown> | null; draft: boolean };
type DateField = "start" | "due";

/** The Create task draft a new dialog starts with (`bE`, TMB:6458). */
export function newCtDraft(s: Snapshot, projectId: string): CtDraft {
  return {
    name: "",
    descHtml: "",
    projectId,
    status: "todo",
    priority: s.settings.defPrio,
    assignee: s.me.id,
    pm: s.me.id,
    dept: "",
    due: "",
    start: "",
    startTime: "",
    time: "",
    estimate: {},
    repeat: null,
    links: [],
    blockNote: "",
    sprintId: "",
    id: createId(),
    files: [],
  };
}

/** Whether an open Create task draft holds anything to lose (drafts.js:398-406). */
export function ctDirty(ui: Pick<UiState, "ct" | "ctBase">): boolean {
  const ct = ui.ct;
  if (!ct) return false;
  const descText = ct.descHtml.replace(/<[^>]*>/g, "").replace(/&nbsp;| /g, " ").trim();
  return JSON.stringify(ct) !== ui.ctBase || !!ct.name.trim() || !!descText || /<img\b/i.test(ct.descHtml);
}

type FieldName = Extract<TaskMenu, { type: "field" }>["field"];

export function dialogValues(server: Snapshot, ui: UiState, d: TaskDeps, ctx: TaskContext, openField: (id: string, field: FieldName) => (e: MouseEvent) => void) {
  const menu = ui.menu && typeof ui.menu === "object" && ui.menu.type !== "spmenu" ? (ui.menu as TaskMenu) : null;
  const today = d.today;
  const setDp = (patch: Partial<DpState>) => d.setUi({ dp: { ...d.getUi().dp, ...patch } });

  // ---- Dates of a task or a draft ---------------------------------------
  const datesOf = (id: string): Dates | null => {
    const now = d.getUi();
    if (id === "_ct") return now.ct ? { ...now.ct, draft: true } : null;
    if (id === "_mtnew") return { ...now.mtDraftTask, repeat: null, draft: true };
    if (id === "_new") return { ...now.subNew, repeat: null, draft: true };
    const t = d.getServer().tasks[id];
    return t ? { start: t.start, due: t.due, startTime: t.startTime, time: t.time, repeat: t.repeat, draft: false } : null;
  };
  /** Sets dates (start stays on or before due), on the draft or through the store (`Gp`). */
  const writeDates = (id: string, set: Partial<Omit<Dates, "draft">>) => {
    const cur = datesOf(id);
    if (!cur) return;
    const next = keepStartBeforeDue(cur, set);
    const patch: Partial<Omit<Dates, "draft">> = {};
    for (const k of ["start", "due", "startTime", "time", "repeat"] as const) if (JSON.stringify(next[k]) !== JSON.stringify(cur[k])) (patch as Record<string, unknown>)[k] = next[k];
    if (!Object.keys(patch).length) return;
    const now = d.getUi();
    if (id === "_ct") {
      if (now.ct) d.setUi({ ct: { ...now.ct, ...patch } });
    } else if (id === "_mtnew" || id === "_new") {
      const { repeat: _r, ...rest } = patch;
      void _r;
      if (id === "_mtnew") d.setUi({ mtDraftTask: { ...now.mtDraftTask, ...rest } });
      else d.setUi({ subNew: { ...now.subNew, ...rest } });
    } else d.acts.update(id, patch as TaskPatch);
  };
  const viewOf = (iso: string) => ({ y: +iso.slice(0, 4), m: +iso.slice(5, 7) - 1 });
  /** Opens the picker on `field` of task `id`; the same chip again closes it (`qi`, TMB:807-850). */
  const openDate = (id: string, field: DateField = "due") => (e: MouseEvent) => {
    stop(e);
    const cur = d.getUi().menu;
    const el = e.currentTarget as HTMLElement;
    if (cur && typeof cur === "object" && cur.type === "due" && cur.id === id && cur.field === field) {
      // Same chip again closes; the other chip (Start moved on to Due) takes the picker over.
      const w = d.refs.date;
      if (w && w !== el && w.isConnected) {
        d.refs.date = el;
        d.setUi({ menu: { ...cur, from: field } });
        return;
      }
      d.setUi({ menu: null });
      return;
    }
    const t = datesOf(id);
    if (!t) return;
    d.refs.date = el;
    // The date of the chip clicked (drafts too: Due opens on Due).
    d.setUi({ menu: { type: "due", id, field, from: field }, dp: { view: viewOf(t[field] || t.start || t.due || today), timeOpen: false, rpOpen: false, rpDraft: null, rpDD: null } });
  };
  /** Moves the open picker to the other field (`wb`). */
  const switchField = (id: string, field: DateField) => {
    const now = d.getUi();
    const m = now.menu;
    const t = datesOf(id);
    if (!t || !m || typeof m !== "object" || m.type !== "due" || m.id !== id) return;
    const u = t[field];
    d.setUi({ menu: { ...m, field }, dp: { view: u ? viewOf(u) : now.dp.view, timeOpen: false, rpOpen: false, rpDraft: null, rpDD: null } });
  };

  // ---- DatePickerPopover (`dp`) ------------------------------------------
  const dueMenu = menu?.type === "due" ? menu : null;
  const bt = dueMenu ? datesOf(dueMenu.id) : null;
  const dp = dueMenu && bt ? datePicker(dueMenu, bt) : ({ open: false } as const);
  function datePicker(m: Extract<TaskMenu, { type: "due" }>, t: Dates) {
    const id = m.id;
    const va = m.field;
    const y0 = va === "due";
    const br = y0 ? "time" : "startTime";
    const st = ui.dp;
    const oo = st.view;
    const label = (iso: string) => ctx.dateLabel(iso);
    const toDue = () => {
      if (t.draft && va === "start" && m.from === "start") switchField(id, "due");
    };
    const days = monthGrid(oo.y, oo.m).map(({ iso, day, inMonth }) => {
      const sel = iso === t[va];
      const isToday = iso === today;
      const end = iso === t.start || iso === t.due;
      return {
        label: day,
        iso,
        sel,
        today: isToday,
        aria: formatDate(iso, ctx.prefs, { weekday: true, year: "always" }),
        cls: sel ? "" : "zt-day",
        bg: sel ? "#0091FF" : end ? "#E6F4FF" : t.start && t.due && iso > t.start && iso < t.due ? "#F0F9FF" : "transparent",
        color: sel ? "#FFFFFF" : end ? "#0060AD" : iso < today || !inMonth ? "#9CA3AF" : "#111827",
        weight: sel || isToday ? 600 : 400,
        border: isToday && !sel ? "1px solid #0091FF" : "0",
        pick: () => {
          writeDates(id, { [va]: iso });
          toDue();
        },
      };
    });
    const times = TIME_SLOTS.map((o) => ({
      label: formatTime(o, ctx.prefs),
      sel: o === t[br],
      bg: o === t[br] ? "#E6F4FF" : "transparent",
      weight: o === t[br] ? 600 : 400,
      pick: () => {
        const cur = datesOf(id);
        writeDates(id, { [br]: o, [va]: cur?.[va] || today });
        setDp({ timeOpen: false });
      },
    }));
    const xt: RepeatDraft = st.rpDraft ?? { ...REPEAT_DEFAULT };
    const freq = repeatFreq(xt);
    const setDraft = (patch: Partial<RepeatDraft>, extra: Partial<DpState> = {}) => {
      const now = d.getUi().dp;
      setDp({ rpDraft: { ...(now.rpDraft ?? { ...REPEAT_DEFAULT }), ...patch }, ...extra });
    };
    const opt = <K extends string>(on: boolean, label: string, pick: (e?: Ev) => void, k: K) => ({ id: k, label, on, onStr: on ? ("true" as const) : ("false" as const), pick });
    const clamp99 = (v: string) => Math.max(1, Math.min(99, parseInt(v, 10) || 1));
    const ddToggle = (which: "freq" | "when" | "end") => (e: MouseEvent) => {
      stop(e);
      setDp({ rpDD: d.getUi().dp.rpDD === which ? null : which });
    };
    return {
      open: true as const,
      anchor: d.refs.date,
      key: `${id}:${va}`,
      today,
      prefs: ctx.prefs,
      activeField: va,
      fields: (["start", "due"] as const).map((o) => ({
        key: o,
        title: o === "start" ? "Start date" : "Due date",
        label: t[o] ? label(t[o]) : "Not set",
        active: va === o,
        hasDate: !!t[o],
        select: () => switchField(id, o),
        // A repeat runs from the due date, so it goes with it (as clearDates).
        clear: () => writeDates(id, { [o]: "", [o === "due" ? "time" : "startTime"]: "", ...(o === "due" ? { repeat: null } : {}) }),
      })),
      close: () => d.setUi({ menu: null, dp: { ...d.getUi().dp, timeOpen: false, rpOpen: false, rpDraft: null } }),
      placement: id === "_ct" ? ("above" as const) : ("auto" as const),
      hasDate: !!t[va],
      showRepeat: y0 && id !== "_mtnew" && id !== "_new",
      rpOpen: st.rpOpen,
      rpClosed: !st.rpOpen,
      rpHas: !!t.repeat,
      calShow: !st.timeOpen && !st.rpOpen,
      timeShow: st.timeOpen && !st.rpOpen,
      rpLabel: t.repeat ? repeatShort(repeatDraft(t.repeat)) : "Never",
      rpValFg: t.repeat ? "#0060AD" : "#9CA3AF",
      rpIconFg: t.repeat ? "#0091FF" : "#6B7280",
      rpToggle: (e?: Ev) => {
        stop(e);
        const open = !d.getUi().dp.rpOpen;
        const cur = datesOf(id);
        setDp({ rpOpen: open, rpDD: null, timeOpen: false, rpDraft: open ? (repeatDraft(cur?.repeat) ?? { ...REPEAT_DEFAULT }) : null });
      },
      rpStop: (e?: Ev) => {
        stop(e);
        writeDates(id, { repeat: null });
        setDp({ rpOpen: false, rpDraft: null });
      },
      rd: xt,
      freqKey: freq,
      freqLabel: ({ daily: "Daily", weekdays: "Every weekday", weekly: "Weekly", monthly: "Monthly", yearly: "Yearly", custom: "Custom…" } as const)[freq],
      isCustom: freq === "custom",
      freqOpen: st.rpDD === "freq",
      whenOpen: st.rpDD === "when",
      freqBorder: st.rpDD === "freq" ? "#0091FF" : "#E5E7EB",
      whenBorder: st.rpDD === "when" ? "#0091FF" : "#E5E7EB",
      ddFreq: ddToggle("freq"),
      ddWhen: ddToggle("when"),
      freqOpts: (
        [
          ["daily", "Daily"],
          ["weekdays", "Every weekday (Mon – Fri)"],
          ["weekly", "Weekly"],
          ["monthly", "Monthly"],
          ["yearly", "Yearly"],
          ["custom", "Custom…"],
        ] as [RepeatFreq, string][]
      ).map(([k, l]) =>
        opt(
          freq === k,
          l,
          (e) => {
            stop(e);
            setDraft(FREQ_PATCH[k], { rpDD: null });
          },
          k,
        ),
      ),
      whenLabel: xt.when === "schedule" ? "On schedule" : "When marked Complete",
      whenOpts: (
        [
          ["done", "When marked Complete"],
          ["schedule", "On schedule"],
        ] as const
      ).map(([k, l]) =>
        opt(
          xt.when === k,
          l,
          (e) => {
            stop(e);
            setDraft({ when: k }, { rpDD: null });
          },
          k,
        ),
      ),
      rdCopy: xt.mode === "copy",
      rdToggleCopy: () => {
        const o = d.getUi().dp.rpDraft ?? xt;
        setDraft({ mode: o.mode === "copy" ? "reopen" : "copy" });
      },
      rdToggleForever: () => {
        const o = d.getUi().dp.rpDraft ?? xt;
        const limited = o.ends === "count" || o.ends === "date";
        setDraft({ ends: limited ? "never" : o.lastEnds || "count", lastEnds: limited ? (o.ends as "count" | "date") : o.lastEnds }, { rpDD: null });
      },
      rdSetEvery: (e: ChangeEvent<HTMLInputElement>) => setDraft({ every: clamp99(e.target.value) }),
      rdSetCount: (e: ChangeEvent<HTMLInputElement>) => setDraft({ count: clamp99(e.target.value) }),
      rdUnits: (
        [
          ["day", "Days"],
          ["week", "Weeks"],
          ["month", "Months"],
          ["year", "Years"],
        ] as const
      ).map(([k, l]) => {
        const on = xt.unit === k;
        return {
          id: k,
          label: l,
          onStr: on ? ("true" as const) : ("false" as const),
          bg: on ? "#FFFFFF" : "transparent",
          shadow: on ? "0 1px 2px rgba(17, 24, 39, 0.08)" : "none",
          weight: on ? 600 : 500,
          pick: (e?: Ev) => {
            stop(e);
            setDraft({ unit: k });
          },
        };
      }),
      rdNever: xt.ends !== "count" && xt.ends !== "date",
      rdLimited: xt.ends === "count" || xt.ends === "date",
      rdCount: xt.ends === "count",
      rdDate: xt.ends === "date",
      endOpen: st.rpDD === "end",
      endBorder: st.rpDD === "end" ? "#0091FF" : "#E5E7EB",
      endLabel: xt.ends === "date" ? "End on" : "Repeat",
      ddEnd: ddToggle("end"),
      endOpts: (
        [
          ["count", "Repeat (times)"],
          ["date", "End on (date)"],
        ] as const
      ).map(([k, l]) =>
        opt(
          xt.ends === k,
          l,
          (e) => {
            stop(e);
            const p = d.getUi().dp.rpDraft ?? xt;
            setDraft({ ends: k, ...(k === "date" && !p.endDate ? { endDate: addMonthsIso(datesOf(id)?.due || today, 1) } : {}) }, { rpDD: null });
          },
          k,
        ),
      ),
      endMin: t.due || today,
      rdSetEnd: (value: string) => setDraft({ endDate: value }),
      rdSave: (e?: Ev) => {
        stop(e);
        const now = d.getUi().dp;
        const cur = datesOf(id);
        if (!now.rpDraft || !cur) return;
        const set: Partial<Omit<Dates, "draft">> = { repeat: repeatToSave(now.rpDraft, cur.repeat) };
        if (!cur.due) set.due = cur.start > today ? cur.start : today;
        writeDates(id, set);
        setDp({ rpOpen: false, rpDraft: null });
      },
      hasTime: !!t[br],
      noTime: !t[br],
      timeLabel: t[br] ? formatTime(t[br], ctx.prefs) : "",
      toggleTime: () => setDp({ timeOpen: !d.getUi().dp.timeOpen }),
      clearTime: () => {
        writeDates(id, { [br]: "" });
        setDp({ timeOpen: false });
      },
      monthLabel: `${MONTHS[oo.m]} ${oo.y}`,
      // Picks today, as the shared calendar's Today does (and shows its month).
      goToday: () => {
        setDp({ view: viewOf(today) });
        writeDates(id, { [va]: today });
        toDue();
      },
      prevMonth: () => setDp({ view: shiftMonth(d.getUi().dp.view, -1) }),
      nextMonth: () => setDp({ view: shiftMonth(d.getUi().dp.view, 1) }),
      days,
      times,
    };
  }

  // ---- CreateTaskDialog (`ct`) ----------------------------------------------
  const ct = ui.ct ? createTask(ui.ct) : ({ open: false, projOpen: false } as const);
  function createTask(at: CtDraft) {
    const setCt = (patch: Partial<CtDraft>) => {
      const now = d.getUi().ct;
      if (now) d.setUi({ ct: { ...now, ...patch } });
    };
    const projMenu = menu?.type === "ctproj";
    const project = server.projects.find((p) => p.id === at.projectId);
    const g0 = !!project;
    const z0 = !!at.name.trim() && g0;
    const av = ctx.person(at.assignee || server.me.id);
    const chips = ctx.statusList(at.projectId);
    const chip = chips.find((x) => x.id === at.status) ?? chips[0];
    const dept = ctx.depts[at.dept] ?? ctx.depts.x;
    const est = typeof at.estimate.estimate === "string" ? at.estimate.estimate : "";
    const rule = repeatDraft(at.repeat);
    const spaces = [...server.spaces].sort((a, b) => a.position - b.position);
    // Sprint: the workspace's open sprints (active first, then planned by date), as Add tasks on the Sprints page offers them.
    const openSprints = sprintsOf(server.sprints.filter((x) => isOpenSprint(server.sprints, x.id)));
    // A sprint completed or deleted while the dialog is open drops out of the draft.
    const sprintPick = isOpenSprint(openSprints, at.sprintId) ? at.sprintId : "";
    const closeCt = (e?: Ev) => {
      stop(e);
      d.setUi({ ct: null, ctBase: null, ctTried: false, menu: null, lk: null, lkEdit: null });
    };
    const noProjects = !server.projects.length;
    const limited = server.membership.role === "member" || server.membership.role === "guest";
    const firstSpace = spaces[0];
    const vals = {
      open: true as const,
      close: closeCt,
      bgClick: (e: MouseEvent) => {
        e.stopPropagation();
        if (d.getUi().menu) d.setUi({ menu: null });
      },
      projLabel: project ? `${server.spaces.find((x) => x.id === project.spaceId)?.name ?? ""} / ${project.name}` : "Choose project",
      projFg: project ? "#111827" : "#6B7280",
      projBorder: projMenu ? "#0091FF" : ui.ctTried && !g0 ? "#DC2626" : "#E5E7EB",
      projErr: ui.ctTried && !g0,
      nameErr: ui.ctTried && !at.name.trim(),
      nameBorder: ui.ctTried && !at.name.trim() ? "#DC2626" : "#E5E7EB",
      projBg: "#FFFFFF",
      openProject: (e: MouseEvent) => {
        e.stopPropagation();
        const cur = d.getUi().menu;
        if (cur && typeof cur === "object" && cur.type === "ctproj") return d.setUi({ menu: null });
        d.refs.ctProj = e.currentTarget as HTMLElement;
        d.setUi({ menu: { type: "ctproj" } });
      },
      projOpen: projMenu,
      projAnchor: d.refs.ctProj,
      spaces: spaces.map((sp) => ({
        id: sp.id,
        name: sp.name,
        projects: server.projects
          .filter((p) => p.spaceId === sp.id)
          .sort((a, b) => a.position - b.position)
          .map((p) => {
            const checked = at.projectId === p.id;
            return {
              id: p.id,
              name: p.name,
              checked,
              checkedStr: checked ? ("true" as const) : ("false" as const),
              rowBg: checked ? "#F0F7FF" : "transparent",
              pick: () => {
                setCt({ projectId: p.id });
                d.setUi({ menu: null });
              },
            };
          }),
      })),
      // "No projects yet" (TM:1790-1802): owners and managers can create the first one.
      noProjects,
      canCreateProject: !limited,
      createFirstLabel: firstSpace ? "Create a project" : "Create a space",
      createFirst: () =>
        d.setUi({ ct: null, ctBase: null, menu: null, spx: firstSpace ? { mode: "project", sid: firstSpace.id, name: "" } : { mode: "space", name: "" } }),
      name: at.name,
      setName: (e: ChangeEvent<HTMLInputElement>) => setCt({ name: e.target.value }),
      nameKey: (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter") {
          e.preventDefault();
          create();
        }
      },
      desc: at.descHtml,
      setDesc: (html: string) => setCt({ descHtml: html }),
      openStatus: openField("_ct", "status"),
      openAssignee: openField("_ct", "assignee"),
      openPm: openField("_ct", "pm"),
      openPrio: openField("_ct", "priority"),
      openDept: openField("_ct", "dept"),
      sprintValue: sprintPick,
      hasSprints: openSprints.length > 0,
      // "No sprint" clears a pick; with none picked the chip just reads "Sprint".
      sprintOptions: [...(sprintPick ? [{ id: "", name: "No sprint" }] : []), ...openSprints.map((x) => ({ id: x.id, name: x.name + (x.status === "active" ? " (active)" : "") }))],
      setSprint: (id: string) => setCt({ sprintId: id }),
      statusLabel: chip.label,
      statusBg: chip.bg,
      statusFg: chip.fg,
      avName: av[0],
      avIni: av[1],
      avBg: av[2],
      avFg: av[3],
      pmName: ctx.person(at.pm || server.me.id)[0],
      hasRepeat: !!rule,
      repeatLong: rule ? repeatLong(rule, at.due, today, { dmy: dateOrder(ctx.prefs) === "dmy", endLabel: (iso) => formatDate(iso, ctx.prefs, { style: "numeric", today }) }) : "",
      // Blocked: why, as on the task itself.
      isBlocked: at.status === "blocked",
      blockNote: at.blockNote,
      setBlockNote: (html: string) => setCt({ blockNote: html }),
      startLabel: at.start ? ctx.dateLabel(at.start) + (at.startTime ? ", " + formatTime(at.startTime, ctx.prefs) : "") : "Start",
      startFg: at.start ? "#111827" : "#6B7280",
      dueLabel: at.due ? ctx.dateLabel(at.due) + (at.time ? ", " + formatTime(at.time, ctx.prefs) : "") : "Due",
      dueFg: at.due ? "#111827" : "#6B7280",
      openStart: openDate("_ct", "start"),
      openDue: openDate("_ct", "due"),
      priority: at.priority,
      prioColor: PRIORITY_COLORS[at.priority as Priority] ?? PRIORITY_COLORS.Normal,
      hasDept: !!at.dept,
      noDept: !at.dept,
      dept: at.dept,
      deptBg: dept[0],
      deptFg: dept[1],
      estimate: est,
      // The time estimate editor (EstimateEditor) on the draft (TMB:6619-6627).
      estimateTask: { ...(at.estimate as EstimateFields), start: at.start, due: at.due, projectId: at.projectId, name: at.name },
      estimateSettings: server.settings.work,
      saveEstimateDays: (days: Record<string, number> | undefined, estimate: string, work: { estimateWork?: number; estimateWorkDays?: Record<string, number> }) => {
        const ct = d.getUi().ct;
        if (!ct) return;
        const next: Record<string, unknown> = { ...ct.estimate, estimate };
        if (days !== undefined) next.estimateDays = days;
        else delete next.estimateDays;
        for (const k of ["estimateWork", "estimateWorkDays"] as const) {
          if (work[k] !== undefined) next[k] = work[k];
          else delete next[k];
        }
        d.setUi({ ct: { ...ct, estimate: next } });
      },
      links: at.links.map((l, i) => linkRow("ct", i, l)),
      hasLinks: at.links.length > 0,
      linkCount: at.links.length || "",
      ...linkForm("ct"),
      // Kept here until the task is created, then uploaded (differences.md #19).
      attachments: at.files.map((f) => ({
        ...f,
        sizeLabel: fileSizeLabel(f.size),
        remove: () => setCt({ files: (d.getUi().ct?.files ?? []).filter((g) => g.id !== f.id) }),
      })),
      attachmentCount: at.files.length || "",
      attach: (e: ChangeEvent<HTMLInputElement>) => {
        const added = pendingFiles(e.target.files ?? []);
        e.target.value = "";
        if (added.length) setCt({ files: [...(d.getUi().ct?.files ?? []), ...added] });
      },
      /** The description's images, under the task's id before it exists. */
      uploadImage: (body: Blob, name: string) => d.files?.upload({ ownerType: "taskdesc", ownerId: at.id, inline: true }, body, name) ?? Promise.resolve(null),
      readOnly: false,
      // The Manager chip's tooltip.
      hint: (at.pm || server.me.id) === server.me.id ? "Manager: you will manage this task" : "Manager",
      createBg: z0 ? "#0070C9" : "#93C5FD",
      createCursor: z0 ? "pointer" : "default",
      offStr: z0 ? ("false" as const) : ("true" as const),
      create: (e?: Ev) => {
        stop(e);
        create();
      },
    };
    return vals;
  }
  /** Runs Create: checks the name and project, sends task.create, closes. False when it couldn't (`ct.create`, TMB:6679-6710). */
  function create(): boolean {
    const now = d.getUi();
    const u = now.ct;
    const s = d.getServer();
    if (!u) return false;
    if (!u.name.trim() || !s.projects.some((p) => p.id === u.projectId)) {
      d.setUi({ ctTried: true });
      return false;
    }
    const id = u.id || createId();
    const done = d.acts.create({
      id,
      projectId: u.projectId,
      parent: "",
      name: u.name.trim(),
      status: u.status,
      priority: (PRIORITIES as readonly string[]).includes(u.priority) ? (u.priority as Priority) : "Normal",
      assignee: u.assignee,
      pm: u.pm,
      dept: u.dept,
      due: u.due,
      start: u.start,
      startTime: u.startTime,
      time: u.time,
      estimate: u.estimate,
      repeat: u.repeat as TaskArgs<"task.create">["repeat"],
      descHtml: u.descHtml,
      links: u.links,
      ...(u.status === "blocked" && u.blockNote ? { blockNoteHtml: u.blockNote } : {}),
      // Only a sprint still open (it may have been completed meanwhile); the server checks again.
      ...(u.sprintId && isOpenSprint(s.sprints, u.sprintId) ? { sprintId: u.sprintId } : {}),
    });
    // The files go up once the task exists, then its detail is read again.
    const files = d.files;
    if (u.files.length && files) {
      void Promise.resolve(done).then(async (ok) => {
        if (ok === false) return;
        for (const f of u.files) await files.upload({ ownerType: "task", ownerId: id }, f.file, f.name);
        await files.reloadDetail(id);
      });
    }
    const group = now.page === "project" ? undefined : statusGroups(ctx).find((g) => g.ids.includes(u.status));
    d.setUi({
      ct: null,
      ctBase: null,
      ctTried: false,
      lk: null,
      lkEdit: null,
      menu: null,
      mtClosed: { ...now.mtClosed, [groupScopeKey(now, "st-" + (group?.id ?? u.status))]: false },
      mtNew: [...now.mtNew, id],
    });
    return true;
  }

  // ---- Links: the add form, the cards and their ⋯ menu (`_b`, `Yb`, `lkm`) ----
  // A scope is "ct" (the Create task draft) or "dt:<taskId>" (task detail).
  type Link = { url: string; title: string };
  function linksOf(scope: string): Link[] | null {
    if (scope === "ct") return d.getUi().ct?.links ?? null;
    if (scope.startsWith("dt:")) return d.getServer().details?.[scope.slice(3)]?.links ?? null;
    return null;
  }
  function writeLinks(scope: string, links: Link[]) {
    const ct = d.getUi().ct;
    if (scope === "ct") {
      if (ct) d.setUi({ ct: { ...ct, links } });
    } else if (scope.startsWith("dt:")) d.setTaskLinks?.(scope.slice(3), links);
  }
  /** The "Add link" form of a scope (one open at a time, `lkOpen`; validation `vl`, TMB:2714-2728). */
  function linkForm(scope: string) {
    const lkOpen = ui.lk?.scope === scope;
    const lkRaw = lkOpen ? ui.lk!.url : "";
    const lkValid = !!linkUrl(lkRaw);
    const addLink = (e?: Ev) => {
      stop(e);
      const now = d.getUi();
      const url = linkUrl(now.lk?.url);
      const links = linksOf(scope);
      if (!url || !links) return;
      writeLinks(scope, [...links, { url, title: (now.lk?.title || "").trim() }]);
      d.setUi({ lk: { scope, url: "", title: "" } });
    };
    return {
      lkOpen,
      lkClosed: !lkOpen,
      lkUrl: lkRaw,
      lkTitle: lkOpen ? ui.lk!.title : "",
      lkStart: (e: MouseEvent) => {
        e.stopPropagation();
        d.setUi({ lk: { scope, url: "", title: "" }, menu: null });
      },
      lkCancel: (e?: Ev) => {
        stop(e);
        d.setUi({ lk: null });
      },
      lkSetUrl: (e: ChangeEvent<HTMLInputElement>) => d.setUi({ lk: { ...d.getUi().lk!, url: e.target.value } }),
      lkSetTitle: (e: ChangeEvent<HTMLInputElement>) => d.setUi({ lk: { ...d.getUi().lk!, title: e.target.value } }),
      lkKey: (e: KeyboardEvent<HTMLInputElement>) => {
        if (e.key === "Enter") {
          e.preventDefault();
          addLink();
        } else if (e.key === "Escape") {
          // Closes just this field (the global Escape skips handled keys).
          e.preventDefault();
          e.stopPropagation();
          d.setUi({ lk: null });
        }
      },
      lkAdd: addLink,
      lkAddBg: lkValid ? "#0070C9" : "#93C5FD",
      lkAddCursor: lkValid ? "pointer" : "default",
      lkOffStr: lkValid ? ("false" as const) : ("true" as const),
      lkBorder: lkOpen && lkRaw && !lkValid ? "#F59E0B" : "#0091FF",
      lkHint: lkOpen && lkRaw && !lkValid ? "This does not look like a link yet." : "",
      lkHintFg: lkOpen && lkRaw && !lkValid ? "#B45309" : "#9CA3AF",
    };
  }
  function linkRow(scope: string, idx: number, link: { url: string; title: string }) {
    const edit = ui.lkEdit && ui.lkEdit.scope === scope && ui.lkEdit.idx === idx ? ui.lkEdit : null;
    const ok = edit ? !!linkUrl(edit.url) : false;
    const lkm = menu?.type === "lkm" && menu.scope === scope && menu.idx === idx;
    const save = (e?: Ev) => {
      stop(e);
      const now = d.getUi();
      const url = linkUrl(now.lkEdit?.url);
      const cur = linksOf(scope);
      if (!url || !cur || !now.lkEdit) return;
      const links = [...cur];
      links[idx] = { url, title: (now.lkEdit.title || "").trim() };
      writeLinks(scope, links);
      d.setUi({ lkEdit: null });
    };
    return {
      ...linkCard(link),
      id: `${idx}:${link.url}`,
      editing: !!edit,
      notEditing: !edit,
      eUrl: edit ? edit.url : "",
      eTitle: edit ? edit.title : "",
      eSetUrl: (e: ChangeEvent<HTMLInputElement>) => d.setUi({ lkEdit: { ...d.getUi().lkEdit!, url: e.target.value } }),
      eSetTitle: (e: ChangeEvent<HTMLInputElement>) => d.setUi({ lkEdit: { ...d.getUi().lkEdit!, title: e.target.value } }),
      eKey: (e: KeyboardEvent<HTMLInputElement>) => {
        e.stopPropagation();
        if (e.key === "Enter") {
          e.preventDefault();
          save();
        } else if (e.key === "Escape") {
          e.preventDefault();
          d.setUi({ lkEdit: null });
        }
      },
      eSave: save,
      eCancel: (e?: Ev) => {
        stop(e);
        d.setUi({ lkEdit: null });
      },
      eBorder: edit && edit.url && !ok ? "#F59E0B" : "#0091FF",
      eSaveBg: ok ? "#0070C9" : "#93C5FD",
      eSaveCursor: ok ? "pointer" : "default",
      moreBg: lkm ? "#E5E7EB" : "transparent",
      moreFg: lkm ? "#111827" : "#9CA3AF",
      openMenu: (e: MouseEvent) => {
        e.preventDefault();
        e.stopPropagation();
        const cur = d.getUi().menu;
        if (cur && typeof cur === "object" && cur.type === "lkm" && cur.scope === scope && cur.idx === idx) return d.setUi({ menu: null });
        const el = e.currentTarget as HTMLElement;
        const root = el.closest("[data-zt-root]") ?? document.body;
        const r = el.getBoundingClientRect();
        const o = root.getBoundingClientRect();
        let top = r.bottom - o.top + 4;
        if (top + 130 > (window.innerHeight || 900) - 10) top = r.top - o.top - 4 - 130;
        d.setUi({ menu: { type: "lkm", scope, idx, url: link.url, title: link.title || "", left: Math.min(r.right - o.left - 180, (window.innerWidth || 1440) - 188), top } });
      },
    };
  }
  const lkMenu = menu?.type === "lkm" ? menu : null;
  const lkm = lkMenu
    ? {
        open: true as const,
        left: `${lkMenu.left}px`,
        top: `${lkMenu.top}px`,
        copyLabel: "Copy link",
        copyFg: "#374151",
        edit: (e?: Ev) => {
          stop(e);
          d.setUi({ lkEdit: { scope: lkMenu.scope, idx: lkMenu.idx, url: lkMenu.url, title: lkMenu.title }, menu: null });
        },
        copy: (e?: Ev) => {
          stop(e);
          try {
            void navigator.clipboard?.writeText(lkMenu.url).catch(() => undefined);
          } catch {
            // Clipboard refused: as in the prototype, nothing else happens.
          }
          d.setUi({ menu: { ...lkMenu, copied: true } });
        },
        remove: (e?: Ev) => {
          stop(e);
          const links = linksOf(lkMenu.scope);
          if (links) writeLinks(lkMenu.scope, links.filter((_, i) => i !== lkMenu.idx));
          // "Link deleted · Undo" puts the list back (architecture.md §5.4); the Create dialog's draft gets no toast (history.js skips `_ct`).
          if (links && lkMenu.scope !== "ct") offerUndo(undoText([{ kind: "link", count: 1 }]), () => writeLinks(lkMenu.scope, links));
          d.setUi({ menu: null, lkEdit: null });
        },
      }
    : ({ open: false } as const);

  return { dp, ct, lkm, openDate, createTask: create, linkForm, linkRow };
}

export type DialogValues = ReturnType<typeof dialogValues>;
export type DpVals = Extract<DialogValues["dp"], { open: true }>;
export type CtVals = Extract<DialogValues["ct"], { open: true }>;
export type LkmVals = Extract<DialogValues["lkm"], { open: true }>;
