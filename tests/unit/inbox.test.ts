// lib/inbox.ts: the tabs' filters, the sidebar count, the 200 + unread cap
// (DemoStore.js withCappedNotes) and the optimistic applies.
import { describe, expect, it } from "vitest";
import { INBOX_APPLY, INBOX_SCHEMAS, MAX_NOTES, inboxCount, keepNotes, tabNotes, type InboxNote } from "@/lib/inbox";
import type { Snapshot } from "@/server/snapshot";
import { inboxValues } from "@/ui/inbox/inboxValues";

const note = (id: string, over: Partial<InboxNote> = {}): InboxNote => ({ id, kind: "task", taskId: "t1", who: "u2", createdAt: 1000, pre: "", hl: "", post: "", read: false, cleared: false, ...over });
const snap = (inbox: InboxNote[], tasks: string[] = ["t1"]) => ({ inbox, sprints: [{ id: "s1" }], tasks: Object.fromEntries(tasks.map((t) => [t, {}])) }) as unknown as Snapshot;

describe("tabs and count (Base:12256-12276, 12659-12673)", () => {
  const notes = [note("a"), note("b", { read: true }), note("c", { cleared: true }), note("d", { read: true, cleared: true })];
  it("All hides cleared; Unread is unread and not cleared; Cleared is cleared", () => {
    expect(tabNotes(notes, "all").map((n) => n.id)).toEqual(["a", "b"]);
    expect(tabNotes(notes, "unread").map((n) => n.id)).toEqual(["a"]);
    expect(tabNotes(notes, "cleared").map((n) => n.id)).toEqual(["c", "d"]);
  });
  it("the badge counts unread, not cleared, of tasks still in the snapshot", () => {
    expect(inboxCount(snap(notes))).toBe(1);
    expect(inboxCount(snap([...notes, note("e", { taskId: "gone" })]))).toBe(1);
    // A sprint's has no task: it counts while the sprint is there.
    expect(inboxCount(snap([note("f", { taskId: "", sprintId: "s1" }), note("g", { taskId: "", sprintId: "gone" })]))).toBe(1);
    expect(inboxCount(snap([]))).toBe(0);
    expect(inboxCount({ tasks: {} } as unknown as Snapshot)).toBe(0);
  });
});

describe("keepNotes", () => {
  it("keeps the newest 200 and every unread one beyond, newest first", () => {
    const many = Array.from({ length: MAX_NOTES + 5 }, (_, i) => note(`n${i}`, { createdAt: i, read: i !== 0 }));
    const kept = keepNotes(many);
    expect(kept).toHaveLength(MAX_NOTES + 1);
    expect(kept[0].id).toBe(`n${MAX_NOTES + 4}`);
    expect(kept.at(-1)!.id).toBe("n0");
  });
  it("a cleared unread one past 200 goes", () => {
    const many = Array.from({ length: MAX_NOTES + 1 }, (_, i) => note(`n${i}`, { createdAt: i, read: true }));
    many[0] = note("n0", { createdAt: 0, cleared: true });
    expect(keepNotes(many).some((n) => n.id === "n0")).toBe(false);
  });
});

describe("applies", () => {
  it("mark, mark all read, delete cleared", () => {
    const s = snap([note("a"), note("b", { cleared: true })]);
    expect(INBOX_APPLY["inbox.mark"](s, { ids: ["a"], read: true }, "me").inbox![0]).toMatchObject({ read: true, cleared: false });
    expect(INBOX_APPLY["inbox.mark"](s, { ids: ["a"], cleared: true }, "me").inbox![0]).toMatchObject({ read: false, cleared: true });
    expect(INBOX_APPLY["inbox.markAllRead"](s, {}, "me").inbox!.every((n) => n.read)).toBe(true);
    expect(INBOX_APPLY["inbox.deleteCleared"](s, {}, "me").inbox!.map((n) => n.id)).toEqual(["a"]);
  });
  it("follow toggles the caller in a loaded detail only", () => {
    const s = { details: { t1: { followers: [] } } } as unknown as Snapshot;
    const on = INBOX_APPLY["task.follow"](s, { taskId: "t1", userId: "me", on: true }, "me");
    expect(on.details!.t1.followers).toEqual(["me"]);
    expect(INBOX_APPLY["task.follow"](on, { taskId: "t1", userId: "me", on: false }, "me").details!.t1.followers).toEqual([]);
    expect(INBOX_APPLY["task.follow"](s, { taskId: "t2", userId: "me", on: true }, "me")).toBe(s);
  });
  it("schemas refuse an empty mark", () => {
    expect(INBOX_SCHEMAS["inbox.mark"].safeParse({ ids: ["a"] }).success).toBe(false);
    expect(INBOX_SCHEMAS["inbox.mark"].safeParse({ ids: [], read: true }).success).toBe(false);
    expect(INBOX_SCHEMAS["inbox.mark"].safeParse({ ids: ["a"], read: true }).success).toBe(true);
  });
});

describe("notes from Claude and the runner", () => {
  const server = {
    ...snap([
      note("ai", { who: "", ai: true, createdAt: 3000 }),
      note("gone", { who: "", createdAt: 2000 }),
      note("run", { who: "", taskId: "", runner: true, pre: "Sign in again", createdAt: 1000 }),
    ]),
    me: { id: "me", name: "Omar" },
    membership: { role: "owner" },
    workspace: { id: "w" },
    people: [],
    projects: [],
    spaces: [],
    folders: [],
    settings: { depts: [] },
  } as unknown as Snapshot;
  const opened: unknown[] = [];
  const v = inboxValues(server, { page: "inbox", ibTab: "all", inboxId: "run" } as never, { today: "2026-12-22", mutate: () => {}, open: (r: unknown) => opened.push(r), getUi: () => ({}) } as never);
  if (!v.pgInbox) throw new Error("not the inbox");
  const rows = v.sections.flatMap((s) => s.items);

  it("an AI note reads Claude; a missing actor still reads Former member", () => {
    expect(rows.map((r) => r.who)).toEqual(["Claude", "Former member", "Tasky"]);
  });
  it("a runner note is shown and counted without a task, and opens nothing", () => {
    expect(v.inboxCount).toBe(3);
    expect(rows[2]).toMatchObject({ task: "Tasky AI", pre: "Sign in again", statusLabel: "" });
    // Nothing to open, so its row shows all of it.
    expect(rows.map((r) => r.wrap)).toEqual([false, false, true]);
    rows[2].open();
    expect(opened).toEqual([]);
    expect(v.cv.open).toBe(false);
  });
});
