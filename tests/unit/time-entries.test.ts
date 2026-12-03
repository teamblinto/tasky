// Phase 11: the pure time rules (lib/timeEntries.ts, lib/estimates.ts
// syncEstimateDays) and the time-entry policy (server/policy.ts
// canTimeEntry, SEC-5), against the prototype's documented behaviour
// (feature-inventory B1.4, B2 §0.4, §1.6).
import { describe, expect, it } from "vitest";
import { syncEstimateDays, syncTaskEstimate, type WorkSchedule } from "@/lib/estimates";
import {
  applyEntryEdit,
  breakSplit,
  dayChange,
  entryDurationError,
  entryMinutes,
  entryTimeRange,
  entryWarnings,
  formatClock,
  isTimeEntryDirty,
  entryDraft,
  newTimer,
  parseEntryDuration,
  pauseTimer,
  resumeTimer,
  timerElapsedMs,
  timerWorkMinutes,
  validateTimeEntry,
  type TimeEntry,
} from "@/lib/timeEntries";
import { canTimeEntry, type PlaceData } from "@/server/policy";

const W: WorkSchedule = { workStart: "09:00", workEnd: "18:00", breakDuration: "1h" };
const e = (over: Partial<TimeEntry> = {}): TimeEntry => ({ id: "e1", taskId: "t1", who: "me", date: "2026-11-30", time: "09:00", mins: 135, workMins: 120, note: "", billable: false, ...over });

describe("durations (timeEntries.js)", () => {
  it("parses H:MM, h/m, decimal hours and bare hours", () => {
    expect(parseEntryDuration("1:30")).toBe(90);
    expect(parseEntryDuration("1h 30m")).toBe(90);
    expect(parseEntryDuration("1.5h")).toBe(90);
    expect(parseEntryDuration("45m")).toBe(45);
    expect(parseEntryDuration("2")).toBe(120);
    expect(parseEntryDuration("")).toBe(0);
    expect(parseEntryDuration("1:75")).toBeNull();
    expect(parseEntryDuration("abc")).toBeNull();
  });
  it("gives the prototype's messages", () => {
    expect(entryDurationError("")).toBe("");
    expect(entryDurationError("x")).toBe("Try a format like 1h 30m, 45m or 1:30.");
    expect(entryDurationError("25h")).toBe("One entry can be up to 24h. Enter the time you worked, or log the rest separately.");
    expect(entryDurationError("0")).toBe("Enter at least 1 minute.");
    expect(entryDurationError("0", true)).toBe("");
  });
  it("adds the break share: 8h worked on a 9h day with 1h break logs 9h", () => {
    expect(entryMinutes(480, W, "2026-11-30")).toBe(540);
    expect(breakSplit(540, 480)).toBe("8h worked + 1h break");
    expect(breakSplit(60, 60)).toBe("");
  });
  it("time ranges show am/pm once in the same half of the day", () => {
    expect(entryTimeRange("10:00", 90)).toBe("10:00–11:30 am");
    expect(entryTimeRange("11:00", 150)).toBe("11:00 am–1:30 pm");
    expect(entryTimeRange("10:00", 90, { time24: true })).toBe("10:00–11:30");
    expect(entryTimeRange("", 90)).toBe("");
  });
  it("warns about a future start, never blocks", () => {
    const now = new Date(2026, 10, 30, 10, 0);
    expect(entryWarnings({ date: "2026-12-01", time: "09:00" }, { now })).toEqual(["This entry is in the future."]);
    expect(entryWarnings({ date: "2026-11-30", time: "10:30" }, { now })).toEqual(["This entry is in the future."]);
    expect(entryWarnings({ date: "2026-11-30", time: "09:30" }, { now })).toEqual([]);
  });
  it("validates the editor's draft", () => {
    expect(validateTimeEntry({ duration: "", date: "2026-11-30", time: "10:00" }, W)).toBe("Enter the time you worked.");
    expect(validateTimeEntry({ duration: "1h", date: "2026-02-30", time: "10:00" }, W)).toBe("Choose a valid date.");
    expect(validateTimeEntry({ duration: "1h", date: "2026-11-30", time: "25:00" }, W)).toBe("Choose a valid time.");
    expect(validateTimeEntry({ duration: "1h", date: "2026-11-30", time: "10:00" }, W)).toBe("");
  });
});

describe("the entry editor (B1.4.6)", () => {
  it("dirty only when a field changed", () => {
    const d = entryDraft(e(), "2026-11-30");
    expect(d.duration).toBe("2h");
    expect(isTimeEntryDirty(d)).toBe(false);
    expect(isTimeEntryDirty({ ...d, note: "  " })).toBe(false);
    expect(isTimeEntryDirty({ ...d, billable: true })).toBe(true);
    expect(isTimeEntryDirty({ ...d, duration: "1h" })).toBe(true);
  });
  it("recomputes minutes only when the duration or the date changes", () => {
    expect(applyEntryEdit(e({ mins: 130 }), { workMins: 120, date: "2026-11-30", time: "11:00", note: " x ", billable: true }, W)).toMatchObject({ mins: 130, time: "11:00", note: "x", billable: true });
    expect(applyEntryEdit(e({ mins: 130 }), { workMins: 120, date: "2026-12-01", time: "09:00", note: "", billable: false }, W)).toMatchObject({ mins: 135 });
  });
});

describe("a Timesheet cell (vE, TMB:6827-6895)", () => {
  it("equal: nothing", () => expect(dayChange([e()], 120, "2026-11-30", W, "10:00", true)).toEqual({ add: null, set: [], remove: [] }));
  it("more: one new entry for the difference, billable default", () => {
    expect(dayChange([e()], 180, "2026-11-30", W, "10:00", true).add).toEqual({ date: "2026-11-30", time: "10:00", workMins: 60, mins: 68, note: "", billable: true });
  });
  it("less: the latest entries are cut first, and one reaching 0 goes", () => {
    const c = dayChange([e({ id: "a", time: "09:00", workMins: 60, mins: 68 }), e({ id: "b", time: "14:00", workMins: 30, mins: 34 })], 40, "2026-11-30", W, "10:00", false);
    expect(c.remove).toEqual(["b"]);
    expect(c.set).toEqual([{ id: "a", workMins: 40, mins: 45 }]);
  });
  it("0 clears the day", () => expect(dayChange([e({ id: "a" }), e({ id: "b", time: "15:00" })], 0, "2026-11-30", W, "10:00", false).remove.sort()).toEqual(["a", "b"]));
  it("an old entry without workMins counts its mins", () => expect(dayChange([e({ workMins: null, mins: 60 })], 60, "2026-11-30", W, "10:00", false).add).toBeNull());
});

describe("the timer (lib/timer.js)", () => {
  // A real start time: like the prototype, startedAt 0 reads as "not running".
  const T = 1_700_000_000_000;
  it("counts wall-clock time, minus pauses", () => {
    const t = newTimer("t1", T);
    expect(timerElapsedMs(t, T + 90_000)).toBe(90_000);
    const p = pauseTimer(t, T + 90_000);
    expect(timerElapsedMs(p, T + 999_999)).toBe(90_000);
    expect(timerElapsedMs(resumeTimer(p, T + 100_000), T + 130_000)).toBe(120_000);
    expect(formatClock(3_725_000)).toBe("1:02:05");
  });
  it("logs at least 1 minute (the flagged sub-minute case, B1.4.4 step 4)", () => {
    expect(timerWorkMinutes(newTimer("t1", T), T + 10_000)).toBe(1);
    expect(timerWorkMinutes(newTimer("t1", T), T + 150_000)).toBe(3);
  });
});

describe("syncEstimateDays (estimates.js:99-149)", () => {
  it("a new label alone goes on the due date", () => {
    expect(syncEstimateDays({ estimate: "3h", due: "2026-12-02" }, { estimate: "2h", due: "2026-12-02" })).toEqual({ estimate: "3h", due: "2026-12-02", estimateDays: { "2026-12-02": 180 } });
  });
  it("without a due date the day maps go", () => {
    expect(syncEstimateDays({ estimate: "3h", estimateDays: { "2026-12-02": 120 }, estimateWork: 100 }, { estimate: "2h", estimateDays: { "2026-12-02": 120 }, estimateWork: 100 })).toEqual({ estimate: "3h" });
  });
  it("moved dates re-bucket the days into the new span and set the label", () => {
    const prev = { estimate: "4h", start: "2026-12-01", due: "2026-12-02", estimateDays: { "2026-12-01": 120, "2026-12-02": 120 } };
    expect(syncEstimateDays({ ...prev, start: "2026-12-02" }, prev)).toMatchObject({ estimate: "4h", estimateDays: { "2026-12-02": 240 } });
  });
  it("leaves a task without day maps alone on a date change", () => {
    const t = { estimate: { estimate: "2h" }, start: "", due: "2026-12-02" };
    expect(syncTaskEstimate({ ...t, due: "2026-12-03" }, t)).toEqual({ ...t, due: "2026-12-03" });
  });
});

describe("canTimeEntry (SEC-5)", () => {
  const data: PlaceData = {
    spaces: [{ id: "s" }],
    folders: [],
    projects: [{ id: "p", spaceId: "s", folderId: null }, { id: "q", spaceId: "s", folderId: null }],
    access: [{ placeType: "project", placeId: "p", userId: "g", kind: "grant" }],
  };
  const roles = [["owner", "o"], ["manager", "m"], ["member", "u"], ["guest", "g"]] as const;
  it.each(roles)("%s: own entries only for edit and delete; create and view follow the project", (role, uid) => {
    const actor = { role, userId: uid };
    expect(canTimeEntry(actor, "create", "p", data)).toBe(true);
    expect(canTimeEntry(actor, "view", "p", data, "x")).toBe(true);
    expect(canTimeEntry(actor, "edit", "p", data, uid)).toBe(true);
    expect(canTimeEntry(actor, "delete", "p", data, uid)).toBe(true);
    expect(canTimeEntry(actor, "edit", "p", data, "someone")).toBe(false);
    expect(canTimeEntry(actor, "delete", "p", data, "someone")).toBe(false);
    expect(canTimeEntry(actor, "delete", "p", data, null)).toBe(false);
  });
  it("a guest can't touch time on an unshared project; nobody without a membership can", () => {
    expect(canTimeEntry({ role: "guest", userId: "g" }, "create", "q", data)).toBe(false);
    expect(canTimeEntry({ role: "guest", userId: "g" }, "view", "q", data)).toBe(false);
    expect(canTimeEntry(null, "view", "p", data)).toBe(false);
  });
});
