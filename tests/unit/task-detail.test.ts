// Task detail's pure rules: which history lines show, breadcrumbs, the
// next-status arrow (`jl`) and the text-draft commit rules.
import { describe, expect, it } from "vitest";
import { taskContext } from "@/lib/selectors/tasks";
import { showsActivity, type TaskDetail } from "@/lib/taskDetail";
import type { Snapshot } from "@/server/snapshot";
import { detailValues, nextStatus, shortCrumb } from "@/ui/tasks/detailValues";
import { checkCommit, DRAFT_ERRORS } from "@/ui/tasks/textDrafts";

describe("showsActivity", () => {
  it("hides a created line unless it is a repeat's next copy", () => {
    expect(showsActivity({ type: "created", to: null })).toBe(false);
    expect(showsActivity({ type: "created", to: { repeat: true } })).toBe(true);
    expect(showsActivity({ type: "status", to: "done" })).toBe(true);
  });
});

describe("breadcrumbs", () => {
  it("breadcrumbs cut at 15 characters", () => {
    expect(shortCrumb("Website Development")).toBe("Website Develop…");
    expect(shortCrumb("Short")).toBe("Short");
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
  // With stage modes (a project with a workflow) the arrow skips what is off the path.
  it.each([
    ["todo", "progress"],
    ["review", "done"],
    ["blocked", "todo"],
    ["done", null],
    ["gone", null],
  ] as const)("in a workflow, %s → %s", (from, to) => expect(nextStatus(list, from, { blocked: "off_path" })).toBe(to));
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

describe("who wrote it: Claude for a run", () => {
  const comment = (id: string, over: Partial<TaskDetail["comments"][number]> = {}) => ({ id, author: "", replyTo: "", html: "<p>Hi</p>", createdAt: 1000, edited: false, likes: [], files: [], ...over });
  const run = { id: "r1", startedBy: "me" };
  const server = {
    me: { id: "me", name: "Omar" },
    membership: { role: "owner" },
    workspace: { id: "w" },
    people: [{ id: "me", name: "Omar", email: "o@x.test" }],
    projects: [],
    spaces: [],
    folders: [],
    sprints: [],
    projectMembers: {},
    settings: { depts: [], work: {}, subtaskLevels: 3 },
    time: { entries: {} },
    tasks: { t1: { id: "t1", name: "Task", status: "todo", priority: "Normal", projectId: "p1", parent: "", assignee: "", pm: "", dept: "", due: "", start: "", time: "", startTime: "", estimate: {}, repeat: null } },
    details: {
      t1: {
        comments: [comment("c1", { run }), comment("c2", { replyTo: "c1" })],
        activity: [
          { id: "a1", actor: "", run, type: "status", from: "todo", to: "review", sub: "", at: 2000 },
          { id: "a2", actor: "", type: "name", from: "", to: "New", sub: "", at: 3000 },
          { id: "a3", actor: "gone", type: "name", from: "", to: "New", sub: "", at: 4000 },
        ],
        attachments: [],
        links: [],
        followers: [],
        subFlags: {},
        logged: { mins: 0, count: 0, pmMins: 0 },
      },
    },
  } as unknown as Snapshot;
  const ui = { detailId: "t1", page: "inbox", menu: null, cDrafts: {}, cFiles: {}, cNext: {}, cReply: null, cmEdit: null, subNew: { assignee: "", priority: "Normal", due: "" }, subDraft: "", textDrafts: {} };
  const deps = { getUi: () => ui, getServer: () => server, today: "2026-12-22", drafts: { value: (_t: string, _f: string, saved: string) => saved } };
  const helpers = { openField: () => () => {}, openDate: () => () => {}, linkForm: () => ({}), linkRow: () => ({}) };
  const { dt } = detailValues(server, ui as never, deps as never, taskContext(server, "2026-12-22"), helpers as never);
  if (!dt.open) throw new Error("closed");

  it("a run's comment is Claude's, with who started it; a gone author is still a former member", () => {
    expect(dt.comments[0]).toMatchObject({ who: "Claude", startedBy: "Started by Omar", replyLabel: "Reply to Claude" });
    expect(dt.comments[1]).toMatchObject({ who: "Former member", startedBy: "", replyWho: "Claude" });
  });
  it("a run's history line is Claude's; others are as before", () => {
    const lines = dt.feed.flatMap((f) => (f.event ? [[f.event.actor, f.event.startedBy]] : []));
    expect(lines).toEqual([["Claude", "Started by Omar"], ["", ""], ["Former member", ""]]);
  });
});

describe("the arrow in a project with a workflow", () => {
  const label = (enabled: boolean) => {
    const server = {
      me: { id: "me", name: "Omar" },
      membership: { role: "owner" },
      workspace: { id: "w" },
      people: [],
      projects: [{ id: "p1", workflow: { enabled, stages: { blocked: "off_path" } } }],
      spaces: [],
      folders: [],
      sprints: [],
      projectMembers: {},
      settings: { depts: [], work: {}, subtaskLevels: 3 },
      time: { entries: {} },
      tasks: { t1: { id: "t1", name: "Task", status: "review", priority: "Normal", projectId: "p1", parent: "", assignee: "", pm: "", dept: "", due: "", start: "", time: "", startTime: "", estimate: {}, repeat: null } },
      details: {},
    } as unknown as Snapshot;
    const ui = { detailId: "t1", page: "inbox", menu: null, cDrafts: {}, cFiles: {}, cNext: {}, cReply: null, cmEdit: null, subNew: { assignee: "", priority: "Normal", due: "" }, subDraft: "", textDrafts: {} };
    const deps = { getUi: () => ui, getServer: () => server, today: "2026-12-22", drafts: { value: (_t: string, _f: string, saved: string) => saved } };
    const helpers = { openField: () => () => {}, openDate: () => () => {}, linkForm: () => ({}), linkRow: () => ({}) };
    const { dt } = detailValues(server, ui as never, deps as never, taskContext(server, "2026-12-22"), helpers as never);
    return dt.open ? dt.nextLabel : "closed";
  };
  it("skips what is off the path only while the workflow is on", () => {
    expect(label(true)).toBe("Move to Complete");
    expect(label(false)).toBe("Move to Blocked");
  });
});
