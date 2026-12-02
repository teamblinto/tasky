// Task detail's pure rules against the prototype's on the same inputs:
// history lines (history.js describeActivity), comment times
// (permissions.js relativeTime), reply snippets (commentReplies.js), convert
// candidates (links.js parentTaskCandidates), estimates and durations
// (lib/estimates.js, workSchedule.js, EstimateEditor, DurationSuggest), the
// next-status arrow (`jl`) and the text-draft commit rules (drafts.js).
import { describe, expect, it } from "vitest";
import * as protoHistory from "@prototype/model/history.js";
import * as protoPerm from "@prototype/model/permissions.js";
import * as protoReplies from "@prototype/lib/commentReplies.js";
import * as protoLinks from "@prototype/model/links.js";
import * as protoEst from "@prototype/lib/estimates.js";
import * as protoTasks from "@prototype/lib/tasks.js";
import * as protoWork from "@prototype/lib/workSchedule.js";
import { durationSuggestions as protoSuggest } from "@prototype/components/shared/DurationSuggest.jsx";
import * as est from "@/lib/estimates";
import { commentSnippet, describeActivity, parentTaskCandidates, relativeTime, showsActivity, type TaskDetail } from "@/lib/taskDetail";
import type { Snapshot } from "@/server/snapshot";
import { nextStatus, shortCrumb } from "@/ui/tasks/detailValues";
import { checkCommit, DRAFT_ERRORS } from "@/ui/tasks/textDrafts";

const fmt = {
  person: (uid: string) => ({ a: "Amina Rahman", o: "Omar Farooq" })[uid as "a"] ?? "Former member",
  status: (id: string) => ({ todo: "To Do", progress: "In Progress", done: "Complete" })[id as "todo"] ?? "Previous status",
  date: (iso: string) => `D(${iso})`,
  duration: (m: number) => est.formatDuration(m),
  project: (id: string) => ({ p1: "Website" })[id as "p1"] ?? "",
};

describe("describeActivity", () => {
  const events = [
    { type: "status", from: "todo", to: "progress" },
    { type: "status", from: "progress", to: "done" },
    { type: "status", from: "done", to: "todo" },
    { type: "status", from: "weird", to: "todo" },
    { type: "assignee", from: "", to: "a" },
    { type: "assignee", from: "a", to: "" },
    { type: "assignee", from: "a", to: "o" },
    { type: "pm", from: "", to: "a" },
    { type: "pm", from: "a", to: "zz" },
    { type: "due", from: "", to: "2026-12-01" },
    { type: "due", from: "2026-12-01", to: "" },
    { type: "start", from: "2026-12-01", to: "2026-12-02" },
    { type: "priority", from: "Normal", to: "High" },
    { type: "name", from: "A", to: "B" },
    { type: "project", from: "p1", to: "p2" },
    { type: "project", from: "", to: "p1" },
    { type: "subtask", to: "Sub" },
    { type: "subdone", to: "Sub" },
    { type: "time", to: 90 },
    { type: "attach", to: "file.pdf" },
    { type: "repeat", to: "2026-12-08" },
    { type: "repeat", to: "" },
    { type: "created", to: { repeat: true } },
    { type: "unknown", to: "" },
  ];
  it.each(events.flatMap((e) => [{ ...e, who: "a" }, { ...e, who: "" }]))("%j", (e) => {
    const mine = describeActivity({ actor: e.who, type: e.type, from: e.from ?? "", to: e.to }, fmt);
    expect(mine).toEqual(protoHistory.describeActivity(e, fmt));
  });
  it("hides a created line unless it is a repeat's next copy", () => {
    expect(showsActivity({ type: "created", to: null })).toBe(false);
    expect(showsActivity({ type: "created", to: { repeat: true } })).toBe(true);
    expect(showsActivity({ type: "status", to: "done" })).toBe(true);
  });
});

describe("relativeTime and snippets", () => {
  const now = Date.UTC(2026, 10, 30, 10, 0, 0);
  it.each([0, 59_000, 60_000, 3_599_000, 3_600_000, 86_400_000 * 2, 86_400_000 * 8, 86_400_000 * 40, 86_400_000 * 400, -5000])("%d ms ago", (ago) => {
    const at = now - ago;
    const theirs = protoPerm.relativeTime(at, now, undefined, {});
    const mine = relativeTime(at, now, () => theirs.timeTooltip);
    expect(mine).toEqual(theirs);
  });
  it.each(["<p>The first layouts look good. Please check the navigation on smaller screens and tell me what you think of them.</p>", '<p><img src="https://x.y/a.png"></p>', "", "<p>  many   spaces\n here </p>"])("commentSnippet(%j)", (html) => {
    expect(commentSnippet(html)).toBe(protoReplies.commentSnippet(html));
  });
  it("breadcrumbs cut at 15 characters", () => {
    expect(shortCrumb("Website Development")).toBe("Website Develop…");
    expect(shortCrumb("Short")).toBe("Short");
  });
});

describe("parentTaskCandidates", () => {
  // p1: a > b > c, d, e; p2: x. Names sort A–Z.
  const mk = (id: string, parent: string, projectId: string, name: string) => ({ id, parent, projectId, name });
  const mine = { a: mk("a", "", "p1", "Alpha"), b: mk("b", "a", "p1", "Bravo"), c: mk("c", "b", "p1", "Charlie"), d: mk("d", "", "p1", "Delta"), e: mk("e", "", "p1", "echo"), x: mk("x", "", "p2", "Xray") };
  const theirs = Object.fromEntries(Object.values(mine).map((t) => [t.id, { name: t.name, parent: t.parent || undefined, project: t.projectId }]));
  it.each([
    ["d", "", Infinity],
    ["d", "", 2],
    ["d", "", 1],
    ["a", "", 3],
    ["a", "", 2],
    ["e", "a", 3],
    ["d", "zz", 3],
  ] as const)("%s, query %j, max %s", (id, q, max) => {
    expect(parentTaskCandidates(mine, id, q, max)).toEqual(protoLinks.parentTaskCandidates(theirs, id, q, max));
  });
});

describe("estimates", () => {
  it.each(["", "0", "2h", "1.5h", "2h 30m", "45m", "90s", "1h 30m 10s", "2", "abc", "3 h", "10m"])("parseDurationMinutes(%j)", (v) => {
    expect(est.parseDurationMinutes(v)).toBe(protoTasks.parseDurationMinutes(v));
  });
  it.each([0, 1, 59.5, 60, 90, 125.25, 3000])("formatDuration(%d)", (m) => {
    expect(est.formatDuration(m)).toBe(protoEst.formatDuration(m));
  });
  it.each(["2", "1.5", "30", "100", "1h 30", "1h 30m", "abc", "", "0", "24", "25"])("durationSuggestions(%j)", (v) => {
    expect(est.durationSuggestions(v)).toEqual(protoSuggest(v));
  });
  const work = { workStart: "09:00", workEnd: "18:00", breakStart: "13:00", breakEnd: "14:00", breakDuration: "1h" };
  it.each([
    [{ estimateDays: { "2026-12-01": 60, "2026-12-03": 90 } }, "2026-12-01", "2026-12-02"],
    [{ estimate: "2h" }, "", "2026-12-02"],
    [{ estimate: "2h" }, "", ""],
  ] as const)("span, by day, minutes and save of %j", (e, start, due) => {
    const t = { ...e, start, due };
    expect(est.taskDateSpan(t)).toEqual(protoEst.taskDateSpan(t));
    expect(est.taskSpanDays(t)).toEqual(protoEst.taskSpanDays(t));
    expect(est.estimateByDay(t)).toEqual(protoEst.estimateByDay(t));
    expect(est.estimateMinutes(t)).toBe(protoEst.estimateMinutes(t));
    expect(est.buildEstimate({ [due || "2026-12-02"]: 120 }, 120, work, due || "2026-12-02")).toEqual(protoEst.buildEstimate({ [due || "2026-12-02"]: 120 }, 120, work, due || "2026-12-02"));
    expect(est.workToTotalMinutes(120, work, "2026-12-02")).toBe(protoWork.workToTotalMinutes(120, work, "2026-12-02"));
  });
});

describe("the next-status arrow (`jl`)", () => {
  const list = [{ id: "todo" }, { id: "progress" }, { id: "review" }, { id: "blocked" }, { id: "done" }];
  it.each([
    ["todo", "progress"],
    ["review", "blocked"],
    ["blocked", "todo"],
    ["done", null],
    ["gone", null],
  ] as const)("%s → %s", (from, to) => expect(nextStatus(list, from)).toBe(to));
});

describe("text drafts (drafts.js commitText)", () => {
  const snap = (over: Partial<Snapshot> = {}) =>
    ({
      tasks: { t1: { id: "t1", name: "Saved name", status: "todo" }, t2: { id: "t2", name: "B", status: "blocked" } },
      details: { t1: { desc: "<p>Saved</p>", blockNote: "" } as TaskDetail, t2: { desc: "", blockNote: "<p>why</p>" } as TaskDetail },
      ...over,
    }) as unknown as Snapshot;
  const draft = (value: string, base: string) => ({ value, base, editedAt: 0 });
  it("writes a changed field and nothing for an unchanged one", () => {
    expect(checkCommit(snap(), "t1:name", draft("  New name ", "Saved name"))).toEqual({ ok: true, write: { id: "t1", field: "name", value: "New name" } });
    expect(checkCommit(snap(), "t2:blockNote", draft("<p>why</p>", "<p>why</p>"))).toEqual({ ok: true });
    expect(checkCommit(snap(), "t1:name", undefined)).toEqual({ ok: true });
  });
  it("keeps the draft with an error: the task is gone, the name is blank, someone else changed it", () => {
    expect(checkCommit(snap(), "zz:name", draft("x", "y"))).toEqual({ ok: false, error: DRAFT_ERRORS.gone });
    expect(checkCommit(snap(), "t1:name", draft("   ", "Saved name"))).toEqual({ ok: false, error: DRAFT_ERRORS.blank });
    expect(checkCommit(snap(), "t2:blockNote", draft("<p>Mine</p>", "<p>Older</p>"))).toEqual({ ok: false, error: DRAFT_ERRORS.conflict });
    // The same change made elsewhere is no conflict.
    expect(checkCommit(snap(), "t2:blockNote", draft("<p>why</p>", "<p>Older</p>"))).toEqual({ ok: true });
  });
  it("a Blocked reason is written only while the task is Blocked", () => {
    expect(checkCommit(snap(), "t1:blockNote", draft("<p>x</p>", ""))).toEqual({ ok: true });
    expect(checkCommit(snap(), "t2:blockNote", draft("<p>x</p>", "<p>why</p>"))).toEqual({ ok: true, write: { id: "t2", field: "blockNote", value: "<p>x</p>" } });
  });
});
