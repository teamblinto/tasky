// Phase 13: the pure Trash and Undo rules. canManageTrash per persona
// (security.md §5 trash rows; TM:599-611; F7, F8), the toast's text
// (history.js:78-155) and which mutations offer it, and the Trash row's
// labels (lib/trash.js, TrashSection.jsx). The DB-backed checks are in
// tests/db/trash.test.ts.
import { describe, expect, it } from "vitest";
import { daysLeftLabel, deletedLabel, trashDaysLeft, undoCountOf, undoKindOf, undoText } from "@/lib/trash";
import { canManageTrash, type Actor, type PlaceData, type Role, type TrashTarget } from "@/server/policy";

const data: PlaceData = {
  spaces: [{ id: "s1" }],
  folders: [],
  projects: [
    { id: "open", spaceId: "s1", folderId: null },
    { id: "shared", spaceId: "s1", folderId: null },
  ],
  access: [
    // The guest has "shared"; the member and the manager were taken off "open".
    { placeType: "project", placeId: "shared", userId: "guest", kind: "grant" },
    { placeType: "project", placeId: "open", userId: "member", kind: "revoke" },
    { placeType: "project", placeId: "open", userId: "takenOff", kind: "revoke" },
  ],
};
const who = (role: Role, userId: string = role): Actor => ({ role, userId });
const entry = (type: TrashTarget["type"], deletedBy: string, projectId: string | null, ownerId = deletedBy): TrashTarget => ({ type, deletedBy, ownerId, projectId });

describe("canManageTrash (SEC-1 trash rows)", () => {
  const cases: [string, Actor, TrashTarget, boolean][] = [
    // Personal notes: their owner only, whatever the role (F7).
    ["owner: someone else's personal note", who("owner"), entry("note", "member", null), false],
    ["manager: someone else's personal note", who("manager"), entry("note", "member", null), false],
    ["member: own personal note", who("member"), entry("note", "member", null), true],
    ["guest: own personal note", who("guest"), entry("note", "guest", null), true],
    // Tasks and project notes.
    ["owner: anyone's task", who("owner"), entry("task", "member", "shared"), true],
    ["owner: a task in a deleted project", who("owner"), entry("task", "member", "gone"), true],
    ["manager: anyone's project note", who("manager"), entry("projnote", "member", "shared"), true],
    ["manager taken off the project: no", who("manager", "takenOff"), entry("task", "owner", "open"), false],
    ["member: someone else's task", who("member"), entry("task", "owner", "shared"), false],
    ["member: own task", who("member"), entry("task", "member", "shared"), true],
    ["member: own task, taken off its project since", who("member"), entry("task", "member", "open"), false],
    ["member: own task in a deleted project (dropped from their view)", who("member"), entry("task", "member", "gone"), false],
    ["manager: a task in a deleted project", who("manager"), entry("task", "member", "gone"), true],
    ["guest: own task in a shared project", who("guest"), entry("task", "guest", "shared"), true],
    ["guest: own task, project not shared", who("guest"), entry("task", "guest", "open"), false],
    ["guest: someone else's task", who("guest"), entry("projnote", "owner", "shared"), false],
    // By user id, never by display name (F8): another person with my name is not me.
    ["member: deleted by a namesake", who("member"), entry("task", "member-2", "shared"), false],
    ["no actor", null, entry("task", "owner", "shared"), false],
  ];
  it.each(cases)("%s", (_, actor, e, expected) => {
    expect(canManageTrash(actor, e, data)).toBe(expected);
  });
});

describe("the Undo toast's text (history.js:78-155)", () => {
  it("one kind, one or many", () => {
    expect(undoText([{ kind: "task", count: 1 }])).toBe("Task deleted");
    expect(undoText([{ kind: "subtask", count: 1 }])).toBe("Subtask deleted");
    expect(undoText([{ kind: "note", count: 1 }])).toBe("Note deleted");
    expect(undoText([{ kind: "comment", count: 2 }])).toBe("Comments deleted");
    expect(undoText([{ kind: "time", count: 1 }])).toBe("Time entry deleted");
    expect(undoText([{ kind: "time", count: 3 }])).toBe("Time entries deleted");
    expect(undoText([{ kind: "link", count: 1 }])).toBe("Link deleted");
    expect(undoText([{ kind: "attachment", count: 2 }])).toBe("Attachments deleted");
  });
  it("the same text twice shows once; different texts count", () => {
    expect(undoText([{ kind: "task", count: 1 }, { kind: "task", count: 1 }])).toBe("Task deleted");
    expect(undoText([{ kind: "task", count: 1 }, { kind: "comment", count: 1 }])).toBe("2 items deleted");
    expect(undoText([])).toBe("");
  });
  it("only a delete with a batch offers it", () => {
    expect(undoKindOf("task.delete", { batch: "b", subtask: false })).toBe("task");
    expect(undoKindOf("task.delete", { batch: "b", subtask: true })).toBe("subtask");
    expect(undoKindOf("note.delete", { batch: "b" })).toBe("note");
    expect(undoKindOf("note.delete", { notes: [], removed: ["x"] })).toBeNull(); // an empty note: no Trash, no toast
    expect(undoKindOf("comment.delete", { batch: "b" })).toBe("comment");
    expect(undoKindOf("file.remove", { batch: "b" })).toBe("attachment");
    // Phase 11: a time entry's delete offers Undo ("Time entry deleted", history.js).
    expect(undoKindOf("time.delete", { batch: "b", entries: [], removed: ["e1"], timer: null })).toBe("time");
    expect(undoText([{ kind: "time", count: 1 }])).toBe("Time entry deleted");
    // A Timesheet cell lowered or cleared: a toast only when it removed entries (the server's batch).
    expect(undoKindOf("time.setDay", { batch: "b", entries: [], removed: ["e1", "e2"], timer: null })).toBe("time");
    expect(undoCountOf("time.setDay", { batch: "b", entries: [], removed: ["e1", "e2"], timer: null })).toBe(2);
    expect(undoText([{ kind: "time", count: 2 }])).toBe("Time entries deleted");
    expect(undoKindOf("time.setDay", { entries: [{ id: "e3" }], removed: [], timer: null })).toBeNull();
    expect(undoCountOf("time.delete", { batch: "b", removed: ["e1"] })).toBe(1);
    // A project's or space's delete sends its tasks to Trash without a toast; undo itself never shows one.
    expect(undoKindOf("project.delete", { batch: "b" })).toBeNull();
    expect(undoKindOf("space.delete", { batch: "b" })).toBeNull();
    expect(undoKindOf("undo", { tasks: {} })).toBeNull();
  });
});

describe("Trash row labels (trash.js, TrashSection.jsx)", () => {
  const DAY = 86_400_000;
  const now = new Date(2026, 11, 3, 12, 0).getTime();
  it("days left", () => {
    expect(trashDaysLeft(now, now)).toBe(30);
    expect(daysLeftLabel(now - 28.5 * DAY, now)).toBe("2 days left");
    expect(daysLeftLabel(now - 29.5 * DAY, now)).toBe("1 day left");
    expect(daysLeftLabel(now - 31 * DAY, now)).toBe("Deletes today");
  });
  it("Today, Yesterday, then the date in the person's format", () => {
    expect(deletedLabel(now - 60_000, now)).toBe("Today");
    expect(deletedLabel(now - DAY, now)).toBe("Yesterday");
    expect(deletedLabel(new Date(2026, 10, 20, 9).getTime(), now, { dateFmt: "dmy" })).toBe("20/11/2026");
  });
});
