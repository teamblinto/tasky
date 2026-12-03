// The timer and Log time view values (prototype TaskyModel.js timerVals,
// startTimer, stopTimer, openTimeEntry, saveTimeEntry; TaskyModelBase.js
// `w0` and the `tl` view model, TMB:3259-3301, 4196-4405;
// model/managerTime.js timeLogPeople): the header pill, the task detail's
// Time log field, the "Switch timer?" dialog, the Log time popover and the
// time entry editor. Writes go through lib/timeEntries.ts mutations; the
// timer is the server's (memberships.timer), so it follows across devices.
import { formatDate, formatTime, type DateFormatPrefs } from "@/lib/dateFormat";
import { formatDuration, parseDurationMinutes, workToTotalMinutes } from "@/lib/estimates";
import { createId } from "@/lib/ids";
import { initialsOf } from "@/lib/selectors/tasks";
import type { Mutation } from "@/lib/store";
import {
  asTimer,
  breakSplit,
  entryDraft,
  entryDurationError,
  entryMinutes,
  entryTimeRange,
  entryWarnings,
  isTimeEntryDirty,
  localIso,
  MAX_ENTRY_MINS,
  MAX_TOTAL_MINS,
  parseEntryDuration,
  quarterTime,
  timeMutation,
  timerWorkMinutes,
  validateTimeEntry,
  applyEntryEdit,
  type EntryDraft,
  type TimeArgs,
  type TimeEntry,
  type TimeMutationName,
} from "@/lib/timeEntries";
import type { Snapshot } from "@/server/snapshot";
import type { UiState } from "@/ui/shell/viewModel";

/** The Log time popover (the prototype's `menu: {type: "tlog"}`): from Stop (`timer`), `next` is the switch target. */
export type TimeMenu = { type: "tlog"; id: string; left: number; top: number; timer?: boolean; next?: string | null };

/** Log time's fields and the entry editor's draft (the prototype's log* keys and `logEdit`). */
export type TimeUi = {
  /** "Switch timer?": the task to start. */
  switchTo: string | null;
  logDraft: string;
  logNote: string;
  /** null: the workspace's billable default. */
  logBillable: boolean | null;
  logDate: string;
  logTime: string;
  logCalOpen: boolean;
  logTimeOpen: boolean;
  logEntriesOpen: boolean;
  logEdit: EntryDraft | null;
};

export const TIME_UI: TimeUi = { switchTo: null, logDraft: "", logNote: "", logBillable: null, logDate: "", logTime: "", logCalOpen: false, logTimeOpen: false, logEntriesOpen: false, logEdit: null };

export type TimeDeps = {
  getServer: () => Snapshot;
  getUi: () => UiState;
  setUi: (patch: Partial<UiState>) => void;
  mutate: (m: Mutation<Snapshot>) => unknown;
};

type Ev = { stopPropagation?: () => void; preventDefault?: () => void; currentTarget?: unknown } | null | undefined;
const stop = (e: Ev) => e?.stopPropagation?.();

/** The element Log time is anchored at (the prototype's `timeLogAnchor`): one popover per tab. */
let logAnchor: HTMLElement | null = null;

const timeUi = (d: TimeDeps) => d.getUi().time;
const setTime = (d: TimeDeps, patch: Partial<TimeUi>, rest: Partial<UiState> = {}) => d.setUi({ ...rest, time: { ...timeUi(d), ...patch } });
const send = <N extends TimeMutationName>(d: TimeDeps, name: N, args: TimeArgs<N>) => d.mutate(timeMutation(name, args));

/** Whether this person can time task `id` (canTimeTask, TM:1678-1688): a task they can open (every such task can be edited, O5). */
export const canTimeTask = (s: Snapshot, id: string | null | undefined) => !!id && !!s.tasks[id];
export const timerOf = (s: Snapshot) => asTimer(s.membership.timer);
/** Live entries of a task, oldest first (tasks that left the snapshot drop theirs). */
export const taskEntries = (s: Snapshot, taskId: string) => Object.values(s.time.entries).filter((e) => e.taskId === taskId);
/** The task detail's "Time log" total (every person's, break included). */
export function taskLogged(s: Snapshot, taskId: string | null | undefined): { mins: number; count: number; pmMins: number } {
  const list = taskId ? taskEntries(s, taskId) : [];
  const pm = taskId ? s.tasks[taskId]?.pm || s.me.id : "";
  return { mins: list.reduce((a, e) => a + e.mins, 0), count: list.length, pmMins: list.filter((e) => e.who === pm).reduce((a, e) => a + e.mins, 0) };
}

/** Below (or above, without room) `el`, relative to the app root, 360 px wide (w0, TMB:3259-3301). */
function placeAt(el: Element | null): { left: number; top: number } {
  const root = el?.closest("[data-zt-root]");
  if (!el || !root) return { left: 8, top: 8 };
  const r = el.getBoundingClientRect();
  const o = root.getBoundingClientRect();
  let top = r.bottom - o.top + 4;
  if (top + 300 > (window.innerHeight || 900) - 10) top = r.top - o.top - 4 - 300;
  return { left: Math.max(8, Math.min(r.left - o.left - 4, (window.innerWidth || 1440) - 376)), top: Math.max(8, top) };
}

const billableDefault = (s: Snapshot) => s.wsSettings.billableDefault === true;

/** Start (or resume) the timer on `id`; another task's timer asks first (TM:1691-1705). */
export function startTimer(d: TimeDeps, id: string) {
  const s = d.getServer();
  if (!canTimeTask(s, id)) return;
  const t = timerOf(s);
  if (t && t.taskId !== id && canTimeTask(s, t.taskId)) setTime(d, { switchTo: id }, { menu: null });
  else if (t && t.taskId === id) {
    if (t.paused) send(d, "timer.resume", {});
  } else send(d, "timer.start", { taskId: id, ...(t ? { replace: true } : {}) });
}

/**
 * Stop (TM:1715-1781): log the measured work at once, as the dialog's Save
 * would (today, at the timer's start rounded down to 15 minutes when that
 * was today), then clear the timer or start `next`. Time a single entry
 * can't hold (over 24h) pauses the timer and opens Log time with it.
 */
export function stopTimer(d: TimeDeps, anchor: Element | null, next: string | null = null) {
  const s = d.getServer();
  const t = timerOf(s);
  if (!t) return;
  if (!canTimeTask(s, t.taskId)) {
    send(d, "timer.discard", {});
    setTime(d, { switchTo: null });
    return;
  }
  const now = new Date();
  const today = localIso(now);
  const since = new Date(t.since || Date.now());
  const time = quarterTime(localIso(since) === today ? since : now);
  const work = timerWorkMinutes(t);
  const to = next && next !== t.taskId ? next : null;
  if (work <= MAX_ENTRY_MINS && workToTotalMinutes(work, s.settings.work, today) <= MAX_TOTAL_MINS) {
    send(d, "timer.log", { id: createId(), date: today, time, workMins: work, note: "", billable: billableDefault(s), ...(to ? { next: to } : {}) });
    setTime(d, { switchTo: null });
    return;
  }
  if (!t.paused) send(d, "timer.pause", {});
  const el = anchor && (anchor as HTMLElement).isConnected ? (anchor as HTMLElement) : document.querySelector<HTMLElement>("[data-timer-anchor]");
  logAnchor = el?.closest("[data-zt-root]") ? el : null;
  setTime(
    d,
    { switchTo: null, logDraft: formatDuration(work), logNote: "", logBillable: null, logDate: today, logTime: time, logCalOpen: false, logTimeOpen: false, logEntriesOpen: false },
    { menu: { type: "tlog", id: t.taskId, ...placeAt(el), timer: true, next: to } },
  );
}

/** Opens Log time for task `id` at `el` (w0); `date`: a Timesheet cell's day. Clicking again closes it. */
export function openLog(d: TimeDeps, id: string, el: HTMLElement | null, date?: string, draft = "") {
  const menu = d.getUi().menu;
  if (menu && typeof menu === "object" && menu.type === "tlog") {
    d.setUi({ menu: null });
    return;
  }
  logAnchor = el;
  const now = new Date();
  setTime(
    d,
    { logDraft: draft, logNote: "", logBillable: null, logDate: date || localIso(now), logTime: quarterTime(now), logCalOpen: false, logTimeOpen: false, logEntriesOpen: false },
    { menu: { type: "tlog", id, ...placeAt(el) } },
  );
}

/** Opens the time entry editor on your own entry (openTimeEntry, TM:481-517); a dirty one open asks first. */
export function openEntry(d: TimeDeps, entry: TimeEntry, ask: (go: () => void) => void) {
  const s = d.getServer();
  if (entry.who !== s.me.id || !canTimeTask(s, entry.taskId)) return;
  const go = () => setTime(d, { logEdit: entryDraft(entry, localIso(new Date())) });
  if (isTimeEntryDirty(timeUi(d).logEdit)) ask(go);
  else go();
}

/** The editor's Save (saveTimeEntry, TM:518-574): true when it closed. */
export function saveTimeEntry(d: TimeDeps): boolean {
  const s = d.getServer();
  const q = timeUi(d).logEdit;
  if (!q) return true;
  const stored = s.time.entries[q.entryId];
  const error = !stored
    ? "This time entry was deleted. Close the editor to continue."
    : stored.who !== s.me.id || !canTimeTask(s, q.taskId)
      ? "You can only edit your own time entries in accessible projects."
      : JSON.stringify(stored) !== JSON.stringify(q.base)
        ? "This entry changed elsewhere. Close and reopen it before editing."
        : validateTimeEntry(q, s.settings.work);
  if (error) {
    setTime(d, { logEdit: { ...q, error } });
    return false;
  }
  if (isTimeEntryDirty(q)) send(d, "time.edit", { id: q.entryId, workMins: parseEntryDuration(q.duration) ?? 0, date: q.date, time: q.time, note: q.note, billable: q.billable });
  setTime(d, { logEdit: null });
  return true;
}

type Person = { name: string; photo: string; ini: string };
const personOf = (s: Snapshot, uid: string): Person | null => {
  const p = s.people.find((x) => x.id === uid);
  return p ? { name: p.name, photo: p.image ?? "", ini: initialsOf(p.name) } : null;
};
const label = (mins: number) => formatDuration(Math.round(mins || 0)) || "0h";

/** "Logged by person" (managerTime.js timeLogPeople): the assignee and manager, plus anyone who logged; [] with one person. */
function timeLogPeople(s: Snapshot, taskId: string) {
  const task = s.tasks[taskId];
  if (!task) return [];
  const me = s.me.id;
  const assignee = task.assignee || me;
  const pm = task.pm || me;
  const totals = new Map<string, number>([[assignee, 0]]);
  totals.set(pm, totals.get(pm) || 0);
  for (const e of taskEntries(s, taskId)) if (e.who) totals.set(e.who, (totals.get(e.who) || 0) + e.mins);
  if (totals.size < 2) return [];
  return [...totals.entries()].map(([uid, mins]) => {
    const name = s.people.find((p) => p.id === uid)?.name || "Former member";
    const estimate = uid === assignee ? String(task.estimate.estimate ?? "") : uid === pm ? s.time.pmEstimates[taskId] || "" : "";
    const est = parseDurationMinutes(estimate);
    return {
      uid,
      name: name.split(/\s+/)[0],
      ini: initialsOf(name),
      photo: s.people.find((p) => p.id === uid)?.image ?? "",
      role: uid === assignee && uid === pm ? "" : uid === assignee ? "assignee" : uid === pm ? "manager" : "",
      logged: label(mins),
      estimate: est ? label(est) : "",
      over: !!est && mins > est,
    };
  });
}

/** The task detail's Time log field: its timer button and the Log time opener (timerVals, TM:2915-2920). */
export function timerField(s: Snapshot, id: string | null, d: TimeDeps) {
  const t = timerOf(s);
  return {
    canTime: canTimeTask(s, id),
    timerHere: !!t && !!id && t.taskId === id && canTimeTask(s, id),
    startTimer: (e?: Ev) => {
      stop(e);
      if (id) startTimer(d, id);
    },
    openLog: (e?: Ev) => {
      stop(e);
      if (id) openLog(d, id, (e?.currentTarget as HTMLElement | undefined) ?? null);
    },
  };
}

/** Everything the timer and Log time components read (the prototype's `timer`, `timerSwitch`, `tl`, `logEditor`). */
export function timeValues(s: Snapshot, ui: UiState, d: TimeDeps, prefs: DateFormatPrefs, ask: (go: () => void) => void) {
  const tu = ui.time;
  const tm = timerOf(s);
  const ok = !!tm && canTimeTask(s, tm.taskId);
  const controls = {
    togglePause: (e?: Ev) => {
      stop(e);
      const cur = timerOf(d.getServer());
      if (cur) send(d, cur.paused ? "timer.resume" : "timer.pause", {});
    },
    stop: (e?: Ev) => {
      stop(e);
      stopTimer(d, (e?.currentTarget as Element | undefined) ?? null);
    },
  };
  const timer = {
    active: ok,
    // The task was deleted or the person lost access: cleared quietly.
    stale: !!tm && !ok,
    clearStale: () => {
      const cur = timerOf(d.getServer());
      if (cur && !canTimeTask(d.getServer(), cur.taskId)) {
        send(d, "timer.discard", {});
        setTime(d, { switchTo: null });
      }
    },
    taskId: ok ? tm.taskId : null,
    taskName: ok ? s.tasks[tm.taskId].name : "",
    paused: ok && tm.paused,
    running: ok && !tm.paused,
    data: ok ? tm : null,
    openTask: (e?: Ev) => {
      stop(e);
      const cur = timerOf(d.getServer());
      if (cur) d.setUi({ detailId: cur.taskId, menu: null });
    },
    ...controls,
  };

  const to = tu.switchTo ? s.tasks[tu.switchTo] : undefined;
  const timerSwitch = {
    open: ok && !!to && tu.switchTo !== tm.taskId,
    from: ok ? s.tasks[tm.taskId].name : "",
    to: to?.name || "",
    worked: ok ? formatDuration(timerWorkMinutes(tm)) : "",
    cancel: () => setTime(d, { switchTo: null }),
    discard: () => {
      const id = timeUi(d).switchTo;
      if (id && canTimeTask(d.getServer(), id)) send(d, "timer.start", { taskId: id, replace: true });
      else send(d, "timer.discard", {});
      setTime(d, { switchTo: null });
    },
    logFirst: () => stopTimer(d, null, timeUi(d).switchTo),
  };

  // ---- Log time (the `tl` view model) -----------------------------------
  const menu = ui.menu && typeof ui.menu === "object" && ui.menu.type === "tlog" ? (ui.menu as TimeMenu) : null;
  const taskId = menu && s.tasks[menu.id] ? menu.id : null;
  let tl: ReturnType<typeof logValues> | { open: false } = { open: false };
  if (menu && taskId) tl = logValues(s, tu, menu, taskId, d, prefs, ask, ok && tm.taskId === taskId);

  // ---- The time entry editor (`logEditor`) -------------------------------
  const q = tu.logEdit;
  const qErr = q ? validateTimeEntry(q, s.settings.work) : "";
  const qTask = q ? s.tasks[q.taskId] : undefined;
  const logEditor = {
    open: !!q,
    task: qTask?.name || "Task",
    taskColor: qTask ? statusDot(s, qTask) : "#9CA3AF",
    taskDone: qTask?.status === "done",
    author: (q && personOf(s, q.base.who)) || { name: "", photo: "", ini: "" },
    draft: q ?? entryDraft({ id: "", taskId: "", who: "", date: "", time: "", mins: 0, workMins: 0, note: "", billable: false }, ""),
    error: q?.error || "",
    valid: !!q && !qErr,
    durationError: q ? entryDurationError(q.duration) : "",
    inclusiveTime:
      q && !qErr
        ? formatDuration(Math.round(applyEntryEdit(q.base, { workMins: parseEntryDuration(q.duration) ?? 0, date: q.date, time: q.time, note: q.note, billable: q.billable }, s.settings.work).mins)) + " including break"
        : "Enter working time; break is added when saved.",
    warnings: q ? entryWarnings({ date: q.date, time: q.time }) : [],
    change: (field: "duration" | "date" | "time" | "note", value: string) => {
      const cur = timeUi(d).logEdit;
      if (cur) setTime(d, { logEdit: { ...cur, [field]: value, error: "" } });
    },
    billable: !!q?.billable,
    toggleBillable: () => {
      const cur = timeUi(d).logEdit;
      if (cur) setTime(d, { logEdit: { ...cur, billable: !cur.billable, error: "" } });
    },
    save: () => saveTimeEntry(d),
    /** The unsaved-changes prompt's source (registered by TimeEntryEditor). */
    dirty: () => isTimeEntryDirty(timeUi(d).logEdit),
    discard: () => setTime(d, { logEdit: null }),
    close: () => {
      const go = () => setTime(d, { logEdit: null });
      if (isTimeEntryDirty(timeUi(d).logEdit)) ask(go);
      else go();
    },
  };
  return { timer, timerSwitch, tl, logEditor };
}

/** The task's status ring colour (the entry editor's header). */
function statusDot(s: Snapshot, task: Snapshot["tasks"][string]): string {
  const project = s.projects.find((p) => p.id === task.projectId);
  const list = project?.statuses ?? s.folders.find((f) => f.id === project?.folderId)?.statuses ?? s.spaces.find((x) => x.id === project?.spaceId)?.statuses ?? s.workspace.statuses;
  const st = (list ?? []).find((x) => x.id === task.status) as { dot?: string; color?: string } | undefined;
  return st?.dot || st?.color || DEFAULT_DOTS[task.status] || "#9CA3AF";
}
const DEFAULT_DOTS: Record<string, string> = { todo: "#9CA3AF", progress: "#0091FF", review: "#F59E0B", blocked: "#EF4444", done: "#22C55E" };

function logValues(s: Snapshot, tu: TimeUi, menu: TimeMenu, taskId: string, d: TimeDeps, prefs: DateFormatPrefs, ask: (go: () => void) => void, timed: boolean) {
  const me = s.me.id;
  const today = localIso(new Date());
  const date = tu.logDate || today;
  const time = tu.logTime || "10:00";
  const billable = tu.logBillable != null ? tu.logBillable : billableDefault(s);
  const fromTimer = !!menu.timer && timed;
  let ys = parseEntryDuration(tu.logDraft) ?? 0;
  const durationError = entryDurationError(tu.logDraft);
  if (ys > MAX_ENTRY_MINS || workToTotalMinutes(ys, s.settings.work, date) > MAX_TOTAL_MINS) ys = 0;
  const list = taskEntries(s, taskId);
  const close = (e?: Ev) => {
    stop(e);
    d.setUi({ menu: null });
  };
  // Closing Log time opened by Stop: "Discard time" drops the timed time (TM:2943-2950).
  const discard = (e?: Ev) => {
    e?.preventDefault?.();
    stop(e);
    send(d, "timer.discard", {});
    setTime(d, { switchTo: null, logDraft: "", logNote: "" }, { menu: null });
  };
  const save = () => {
    const cur = timeUi(d);
    const sv = d.getServer();
    const work = parseEntryDuration(cur.logDraft);
    const day = cur.logDate || localIso(new Date());
    if (!work || work > MAX_ENTRY_MINS || workToTotalMinutes(work, sv.settings.work, day) > MAX_TOTAL_MINS) return;
    const fields = { id: createId(), date: day, time: cur.logTime || "10:00", workMins: work, note: (cur.logNote || "").trim(), billable: cur.logBillable != null ? cur.logBillable : billableDefault(sv) };
    const m = d.getUi().menu as TimeMenu | null;
    const t = timerOf(sv);
    if (m?.timer && t && t.taskId === m.id) {
      send(d, "timer.log", { ...fields, ...(m.next ? { next: m.next } : {}) });
      setTime(d, { logDraft: "", logNote: "", logBillable: null, logCalOpen: false, logTimeOpen: false }, { menu: null });
      return;
    }
    send(d, "time.create", { ...fields, taskId });
    setTime(d, { logDraft: "", logNote: "", logBillable: null, logCalOpen: false, logTimeOpen: false, logEntriesOpen: true });
  };
  return {
    open: true as const,
    inclusiveTime: ys ? label(entryMinutes(ys, s.settings.work, date)) + " including break" : "Enter working time; break is added when saved.",
    durationError,
    anchor: logAnchor,
    left: menu.left + "px",
    top: menu.top + "px",
    bg: (e: Ev) => stop(e),
    total: label(list.reduce((a, e) => a + e.mins, 0)),
    count: list.length,
    entries: list
      .map((e) => {
        const who = e.who ? personOf(s, e.who) : null;
        const own = e.who === me;
        return {
          id: e.id,
          when: (e.date ? formatDate(e.date, prefs, { style: "numeric" }) : "") + (e.time ? ", " + (entryTimeRange(e.time, e.mins, prefs) || formatTime(e.time, prefs)) : ""),
          note: e.note || "",
          hasNote: !!e.note,
          billable: e.billable === true,
          amount: label(e.mins),
          tip: breakSplit(e.mins, e.workMins),
          whoName: who?.name || "",
          whoPhoto: who?.photo || "",
          whoIni: who?.ini || "?",
          // Your own entries only, for every role (security.md §5, SEC-5; differences.md #60).
          canEdit: own,
          canDelete: own,
          edit: () => openEntry(d, e, ask),
          remove: (ev?: Ev) => {
            stop(ev);
            if (d.getServer().time.entries[e.id]?.who === me) send(d, "time.delete", { id: e.id });
          },
        };
      })
      .reverse(),
    noEntries: list.length === 0,
    entriesOpen: tu.logEntriesOpen,
    entriesStr: (tu.logEntriesOpen ? "true" : "false") as "true" | "false",
    entriesChev: tu.logEntriesOpen ? "rotate(0deg)" : "rotate(-90deg)",
    toggleEntries: (e: Ev) => {
      stop(e);
      setTime(d, { logEntriesOpen: !timeUi(d).logEntriesOpen });
    },
    draft: tu.logDraft,
    note: tu.logNote,
    dateLabel: formatDate(date, prefs, { style: "numeric" }),
    timeLabel: formatTime(time, prefs),
    date,
    time,
    warnings: entryWarnings({ date, time }, { today }),
    pickDate: (iso: string) => setTime(d, { logDate: iso, logCalOpen: false }),
    pickTime: (hm: string) => setTime(d, { logTime: hm, logTimeOpen: false }),
    calOpen: tu.logCalOpen,
    timeOpen: tu.logTimeOpen,
    calBg: tu.logCalOpen ? "#E6F4FF" : "transparent",
    timeBg: tu.logTimeOpen ? "#E6F4FF" : "transparent",
    toggleCal: (e: Ev) => {
      stop(e);
      setTime(d, { logCalOpen: !timeUi(d).logCalOpen, logTimeOpen: false });
    },
    toggleTime: (e: Ev) => {
      stop(e);
      setTime(d, { logTimeOpen: !timeUi(d).logTimeOpen, logCalOpen: false });
    },
    closePickers: () => {
      const cur = timeUi(d);
      if (cur.logCalOpen || cur.logTimeOpen) setTime(d, { logCalOpen: false, logTimeOpen: false });
    },
    typeDraft: (e: { target: { value: string } }) => setTime(d, { logDraft: e.target.value }),
    setNote: (e: { target: { value: string } }) => setTime(d, { logNote: e.target.value }),
    key: (e: { key: string; shiftKey?: boolean; nativeEvent?: { isComposing?: boolean }; preventDefault: () => void }) => {
      // Enter saves; Shift+Enter is a new line in the notes; Escape closes only this popover.
      if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent?.isComposing) {
        e.preventDefault();
        save();
      } else if (e.key === "Escape") {
        e.preventDefault();
        d.setUi({ menu: null });
      }
    },
    save: (e?: Ev) => {
      stop(e);
      save();
    },
    close: fromTimer ? discard : close,
    cancelLabel: fromTimer ? "Discard time" : "",
    timerNote: fromTimer ? "Timer: " + formatDuration(timerWorkMinutes(timerOf(s))) + " worked. Closing this keeps the timer paused." : "",
    saveBg: ys ? "#0070C9" : "#9CC7EA",
    saveCursor: ys ? "pointer" : "default",
    billable,
    toggleBillable: (e?: Ev) => {
      stop(e);
      const cur = timeUi(d);
      setTime(d, { logBillable: !(cur.logBillable != null ? cur.logBillable : billableDefault(d.getServer())) });
    },
    people: timeLogPeople(s, taskId),
  };
}

export type TimeVals = ReturnType<typeof timeValues>;
