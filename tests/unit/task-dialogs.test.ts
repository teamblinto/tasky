// Package E's pure logic: the date picker's calendar, times and Start/Due
// rule (lib/dates.ts), the Repeat panel's labels and drafts (lib/repeat.ts),
// link checks and cards (lib/links.ts), and the status editor's rules
// (lib/statusEditor.ts). Expected values are the prototype's (TMB lines in
// each module's comments).
import { describe, expect, it } from "vitest";
import { keepStartBeforeDue, monthGrid, shiftMonth, TIME_SLOTS } from "@/lib/dates";
import { linkCard, linkUrl } from "@/lib/links";
import { addMonthsIso, FREQ_PATCH, nextRepeat, repeatDraft, repeatFreq, repeatLong, repeatShort, repeatToSave, REPEAT_DEFAULT, type RepeatDraft } from "@/lib/repeat";
import {
  addStatus,
  inheritedStatuses,
  inheritsFrom,
  applyTemplate,
  matchTemplate,
  templateNameTaken,
  BUILTIN_TEMPLATES,
  moveStatus,
  newStatusColor,
  statusEditorNote,
  statusEditorStart,
  statusesToSave,
  statusListBlank,
} from "@/lib/statusEditor";
import { TASK_SCHEMAS, validStatusList } from "@/lib/taskMutations";
import { DEFAULT_STATUSES, type Status, type StatusPlaces } from "@/lib/tasks";

describe("date picker (lib/dates.ts)", () => {
  it("a month grid is 42 days from the Monday on or before the 1st", () => {
    const days = monthGrid(2026, 11); // December 2026: the 1st is a Tuesday
    expect(days).toHaveLength(42);
    expect(days[0]).toEqual({ iso: "2026-11-30", day: 30, inMonth: false });
    expect(days[1]).toEqual({ iso: "2026-12-01", day: 1, inMonth: true });
    expect(days[41].iso).toBe("2027-01-10");
    expect(monthGrid(2026, 5)[0].iso).toBe("2026-06-01"); // June 2026 starts on a Monday
  });
  it("months step across years", () => {
    expect(shiftMonth({ y: 2026, m: 11 }, 1)).toEqual({ y: 2027, m: 0 });
    expect(shiftMonth({ y: 2026, m: 0 }, -1)).toEqual({ y: 2025, m: 11 });
  });
  it("lists 96 times every 15 minutes", () => {
    expect(TIME_SLOTS).toHaveLength(96);
    expect([TIME_SLOTS[0], TIME_SLOTS[1], TIME_SLOTS[37], TIME_SLOTS[95]]).toEqual(["00:00", "00:15", "09:15", "23:45"]);
  });
  it("keeps Start on or before Due: the other date follows the one just set", () => {
    expect(keepStartBeforeDue({ start: "2026-12-01", due: "2026-12-05" }, { start: "2026-12-09" })).toEqual({ start: "2026-12-09", due: "2026-12-09" });
    expect(keepStartBeforeDue({ start: "2026-12-07", due: "2026-12-09" }, { due: "2026-12-03" })).toEqual({ start: "2026-12-03", due: "2026-12-03" });
    expect(keepStartBeforeDue({ start: "", due: "2026-12-09" }, { due: "2026-12-01" })).toEqual({ start: "", due: "2026-12-01" });
  });
});

describe("repeat (lib/repeat.ts)", () => {
  const rule = (over: Partial<RepeatDraft>): RepeatDraft => ({ ...REPEAT_DEFAULT, ...over }) as RepeatDraft;
  it("fills a stored rule with the defaults, and maps legacy strings", () => {
    expect(repeatDraft(null)).toBeNull();
    expect(repeatDraft("weekdays")).toEqual({ ...REPEAT_DEFAULT, unit: "day", skipWk: true });
    expect(repeatDraft("nonsense")).toEqual({ ...REPEAT_DEFAULT, unit: "week", skipWk: false });
    expect(repeatDraft({ every: 2, unit: "month", ends: "count", count: 3, done: 1 })).toMatchObject({ every: 2, unit: "month", when: "done", mode: "copy", count: 3, done: 1 });
  });
  it("names the frequency, short", () => {
    expect(repeatFreq(rule({ unit: "day", skipWk: true }))).toBe("weekdays");
    expect(repeatFreq(rule({ every: 3, unit: "day" }))).toBe("custom");
    expect(repeatFreq(rule({ ...FREQ_PATCH.yearly }))).toBe("yearly");
    expect(repeatShort(rule({ unit: "day", skipWk: true }))).toBe("Weekdays");
    expect(repeatShort(rule({ unit: "month" }))).toBe("Monthly");
    expect(repeatShort(rule({ every: 3, unit: "day" }))).toBe("Every 3 days");
    expect(repeatShort(null)).toBe("");
  });
  it("describes a rule in full (the due chip's tooltip, the Repeat summary)", () => {
    const today = "2026-12-02";
    // 2026-12-07 is a Monday.
    expect(repeatLong(rule({}), "2026-12-07", today)).toBe("every week on Monday");
    expect(repeatLong(rule({ every: 2, unit: "week", skipWk: true, ends: "count", count: 4, done: 1 }), "2026-12-07", today)).toBe("every 2 weeks on Monday, skipping weekends · 3 more times");
    expect(repeatLong(rule({ unit: "month", ends: "count", count: 1 }), "2027-01-31", today)).toBe("every month on day 31 · 1 more time");
    expect(repeatLong(rule({ unit: "year", ends: "date", endDate: "2030-12-31" }), "2026-03-05", today, { endLabel: () => "12/31/2030" })).toBe("every year on Mar 5 · until 12/31/2030");
    expect(repeatLong(rule({ unit: "year" }), "2026-03-05", today, { dmy: true })).toBe("every year on 5 Mar");
    // No due date: from today (a Wednesday).
    expect(repeatLong(rule({}), "", today)).toBe("every week on Wednesday");
    // A month rule keeps the day it started on (Jan 31 → Feb 28 → day 31 again).
    const feb = nextRepeat("2027-01-31", rule({ unit: "month" }) as never);
    expect(repeatLong(rule({ unit: "month", day: feb.day, at: feb.at }), feb.date, today)).toBe("every month on day 31");
  });
  it("saves a draft without its bookkeeping, keeping the done count", () => {
    const saved = repeatToSave(rule({ ends: "date", endDate: "2027-01-01", lastEnds: "count", done: 9 }), { every: 1, unit: "week", ends: "never", done: 2 });
    expect(saved).not.toHaveProperty("lastEnds");
    expect(saved).toMatchObject({ ends: "date", endDate: "2027-01-01", done: 2 });
    expect(TASK_SCHEMAS["task.update"].safeParse({ id: "t1", patch: { repeat: saved } }).success).toBe(true);
    expect(repeatToSave(rule({}), null).done).toBe(0);
  });
  it("adds months, clamping to the month's last day (End on's default)", () => {
    expect(addMonthsIso("2026-01-31", 1)).toBe("2026-02-28");
    expect(addMonthsIso("2026-12-15", 1)).toBe("2027-01-15");
    expect(addMonthsIso("2028-02-29", 12)).toBe("2029-02-28");
  });
});

describe("links (lib/links.ts)", () => {
  it("adds https:// and accepts only host.tld links", () => {
    expect(linkUrl("example.com/a?b=1")).toBe("https://example.com/a?b=1");
    expect(linkUrl(" http://x.io ")).toBe("http://x.io");
    expect(linkUrl("localhost")).toBe("");
    expect(linkUrl("not a link")).toBe("");
    expect(linkUrl("javascript:alert(1)")).toBe("");
    expect(linkUrl("")).toBe("");
  });
  it("cards show Drive, images, Figma and plain hosts", () => {
    expect(linkCard({ url: "https://docs.google.com/document/d/1", title: "" })).toMatchObject({ title: "Google Doc", host: "Google Drive", isDrive: true, iconBg: "#E6F4EA" });
    expect(linkCard({ url: "https://www.example.com/pics/a%20b.png?x=1", title: "" })).toMatchObject({ title: "a b.png", host: "example.com", isImage: true });
    expect(linkCard({ url: "https://www.figma.com/file/x", title: "" })).toMatchObject({ title: "Figma file", isLink: true, iconFg: "#7C3AED" });
    expect(linkCard({ url: "https://example.com/x", title: "  Spec " })).toMatchObject({ title: "Spec", host: "example.com", isLink: true });
  });
});

describe("status editor (lib/statusEditor.ts)", () => {
  const custom: Status[] = [...DEFAULT_STATUSES.slice(0, 4), { id: "qa", name: "QA", color: "#A855F7", group: "active" }, DEFAULT_STATUSES[4]];
  const places: StatusPlaces = {
    workspaceStatuses: null,
    spaces: [{ id: "s1", statuses: custom }, { id: "s2", statuses: null }],
    folders: [{ id: "f1", spaceId: "s1", statuses: null }],
    projects: [
      { id: "p1", spaceId: "s1", folderId: "f1", statuses: null },
      { id: "p2", spaceId: "s2", folderId: null, statuses: DEFAULT_STATUSES.slice(0, 2).concat(DEFAULT_STATUSES[4]) },
    ],
  };
  it("opens on the place's own list, else what it inherits", () => {
    expect(statusEditorStart(places, { type: "space", id: "s1" })).toMatchObject({ custom: true });
    expect(statusEditorStart(places, { type: "folder", id: "f1" })).toEqual({ custom: false, list: custom });
    expect(statusEditorStart(places, { type: "project", id: "p1" }).list.map((s) => s.id)).toEqual(["todo", "progress", "review", "blocked", "qa", "done"]);
    expect(statusEditorStart(places, { type: "project", id: "p2" })).toMatchObject({ custom: true });
    expect(inheritedStatuses(places, { type: "space", id: "s1" })).toBe(DEFAULT_STATUSES);
    expect(inheritedStatuses(places, { type: "project", id: "p2" })).toBe(DEFAULT_STATUSES);
  });
  it("adds at the end of a category, never into Done", () => {
    const list = addStatus(DEFAULT_STATUSES, { id: "n1", name: " Ready ", color: "#14B8A6" }, "notstarted");
    expect(list.map((s) => s.id)).toEqual(["todo", "n1", "progress", "review", "blocked", "done"]);
    expect(list[1]).toEqual({ id: "n1", name: "Ready", color: "#14B8A6", group: "notstarted" });
    expect(addStatus(DEFAULT_STATUSES, { id: "n2", name: "Shipped", color: "#22C55E" }, "closed").map((s) => s.id)).toEqual(["todo", "progress", "review", "blocked", "n2", "done"]);
    expect(addStatus(DEFAULT_STATUSES, { id: "n3", name: "  ", color: "#22C55E" }, "active")).toEqual(DEFAULT_STATUSES);
  });
  it("reorders only within a category and never a locked status", () => {
    expect(moveStatus(DEFAULT_STATUSES, "blocked", "progress")!.map((s) => s.id)).toEqual(["todo", "blocked", "progress", "review", "done"]);
    expect(moveStatus(DEFAULT_STATUSES, "todo", "progress")).toBeNull();
    expect(moveStatus(DEFAULT_STATUSES, "review", "done")).toBeNull();
    const two = addStatus(DEFAULT_STATUSES, { id: "n1", name: "Ready", color: "#14B8A6" }, "notstarted");
    expect(moveStatus(two, "n1", "progress")).toBeNull();
  });
  it("new colours take turns; Save trims names, or inherits again", () => {
    expect(newStatusColor(DEFAULT_STATUSES)).toBe("#0091FF"); // (5 + 4) % 8
    expect(newStatusColor(DEFAULT_STATUSES, "#6366F1")).toBe("#6366F1");
    expect(statusListBlank([{ ...DEFAULT_STATUSES[0], name: " " }])).toBe(true);
    const saved = statusesToSave([{ id: "x", name: " X ", color: "#0091FF" }, ...DEFAULT_STATUSES], false)!;
    expect(saved.map((s) => s.id)).toEqual(["todo", "x", "progress", "review", "blocked", "done"]);
    expect(saved[1]).toEqual({ id: "x", name: "X", color: "#0091FF", group: "active" });
    expect(TASK_SCHEMAS["statuses.set"].safeParse({ placeType: "space", placeId: "s1", statuses: saved }).success).toBe(true);
    expect(statusesToSave(DEFAULT_STATUSES, true)).toBeNull();
  });
  it("says where the list applies, and which place it inherits from", () => {
    expect(statusEditorNote("space", "Noor Studio")).toBe(
      "Every project in Noor Studio uses these statuses, unless a folder or project sets its own. Tasks move from Not started through Active to Done: a task in Complete is done. Drag to change the order within a group.",
    );
    expect(statusEditorNote("project", "Website").startsWith("Statuses for Website. Tasks move")).toBe(true);
    expect(inheritsFrom(places, { type: "workspace", id: "" })).toBeNull();
    expect(inheritsFrom(places, { type: "space", id: "s1" })).toEqual({ type: "workspace", id: "" });
    expect(inheritsFrom(places, { type: "folder", id: "f1" })).toEqual({ type: "space", id: "s1" });
    expect(inheritsFrom(places, { type: "project", id: "p1" })).toEqual({ type: "folder", id: "f1" });
    expect(inheritsFrom(places, { type: "project", id: "p2" })).toEqual({ type: "space", id: "s2" });
  });
  it("a template keeps the ids of statuses the place already has by name", () => {
    const content = BUILTIN_TEMPLATES.find((t) => t.name === "Content")!.statuses;
    const now: Status[] = [DEFAULT_STATUSES[0], { id: "mine", name: "writing ", color: "#EC4899", group: "active" }, DEFAULT_STATUSES[4]];
    const list = applyTemplate(content, now);
    expect(list.map((s) => s.id)).toEqual(["todo", "tpl-ideas", "mine", "tpl-editing", "tpl-scheduled", "done"]);
    expect(list[2]).toMatchObject({ name: "Writing", color: "#0091FF" });
    // "progress" was renamed In Review: it keeps that status, and In Progress gets an id of its own.
    const renamed = applyTemplate(DEFAULT_STATUSES, [DEFAULT_STATUSES[0], { ...DEFAULT_STATUSES[1], name: "In Review" }, DEFAULT_STATUSES[4]]);
    expect(renamed.map((s) => s.name)).toEqual(DEFAULT_STATUSES.map((s) => s.name));
    expect(renamed[2].id).toBe("progress");
    // A built-in id can't leave its category, so it isn't reused for another one.
    const early = applyTemplate([DEFAULT_STATUSES[0], { id: "x", name: "Blocked", color: "#EF4444", group: "notstarted" }, DEFAULT_STATUSES[4]], DEFAULT_STATUSES);
    expect(early[1]).toMatchObject({ id: "x", group: "notstarted" });
    for (const l of [list, renamed, early, ...BUILTIN_TEMPLATES.map((t) => applyTemplate(t.statuses, DEFAULT_STATUSES))]) expect(validStatusList(l)).toBe(true);
  });
  it("names the template a list is the same as, whatever its ids", () => {
    const content = BUILTIN_TEMPLATES.find((t) => t.name === "Content")!;
    expect(matchTemplate(BUILTIN_TEMPLATES, content.statuses.map((s) => (s.id === "tpl-writing" ? { ...s, id: "mine" } : s)))).toBe(content);
    expect(matchTemplate(BUILTIN_TEMPLATES, custom)).toBeUndefined();
    expect(templateNameTaken([], " standard")).toBe(true);
    expect(templateNameTaken([], "Agency")).toBe(false);
  });
});
