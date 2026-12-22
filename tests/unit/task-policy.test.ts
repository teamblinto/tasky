// SEC-1, task rows (security.md §5, §8.1): every persona × every task
// action, as one table. Task access follows the task's project by id (F11):
// every role that can open the project may create, edit, move and delete
// its tasks (O5 default: prototype behaviour, F24/D2). A move needs both
// projects; converting to a subtask needs the parent in the same project,
// and converting to a parent task is checked like editing (F18). Personas:
// owner, manager, member, guest, a manager taken off a project, a removed
// user. The DB-backed refusals are in tests/db/tasks.test.ts.
import { describe, expect, it } from "vitest";
import { canComment, canRun, canTask, isProjectMember, notificationRecipient, type Actor, type CommentAction, type PlaceData, type Role, type TaskAction } from "@/server/policy";

// s1: folder f1 (p1, p2) and p3. s2: p4. The guest has p1; "mgoff" lost p2.
const data: PlaceData = {
  spaces: [{ id: "s1" }, { id: "s2" }],
  folders: [{ id: "f1", spaceId: "s1" }],
  projects: [
    { id: "p1", spaceId: "s1", folderId: "f1" },
    { id: "p2", spaceId: "s1", folderId: "f1" },
    { id: "p3", spaceId: "s1", folderId: null },
    { id: "p4", spaceId: "s2", folderId: null },
  ],
  access: [
    { placeType: "project", placeId: "p1", userId: "guest", kind: "grant" },
    { placeType: "project", placeId: "p2", userId: "mgoff", kind: "revoke" },
  ],
};

const PERSONAS = ["owner", "manager", "member", "guest", "mgoff", "removed"] as const;
type Persona = (typeof PERSONAS)[number];
const actorOf = (p: Persona): Actor => (p === "removed" ? null : { userId: p, role: (p === "mgoff" ? "manager" : p) as Role });

type Row = [label: string, action: TaskAction, project: string, to: string | undefined, allowed: Persona[]];
const ALL: Persona[] = ["owner", "manager", "member", "guest", "mgoff"];
const STAFF_NOT_GUEST: Persona[] = ["owner", "manager", "member", "mgoff"];
const ROWS: Row[] = [
  ["view a task in a shared project", "view", "p1", undefined, ALL],
  ["view a task in a project mgoff was taken off", "view", "p2", undefined, ["owner", "manager", "member"]],
  ["view a task in an unshared project", "view", "p3", undefined, STAFF_NOT_GUEST],
  ["view a task in a project that doesn't exist", "view", "gone", undefined, []],

  ["create a task in a shared project", "create", "p1", undefined, ALL],
  ["create a task in a project mgoff was taken off", "create", "p2", undefined, ["owner", "manager", "member"]],
  ["create a task in an unshared project", "create", "p3", undefined, STAFF_NOT_GUEST],

  ["edit fields, status, complete", "edit", "p1", undefined, ALL],
  ["edit a task in a project mgoff was taken off", "edit", "p2", undefined, ["owner", "manager", "member"]],
  ["edit a task in an unshared project", "edit", "p4", undefined, STAFF_NOT_GUEST],

  ["move between two projects the actor can open", "move", "p1", "p3", STAFF_NOT_GUEST],
  ["move into a project mgoff was taken off", "move", "p3", "p2", ["owner", "manager", "member"]],
  ["move out of a project mgoff was taken off", "move", "p2", "p3", ["owner", "manager", "member"]],
  ["move without a destination", "move", "p1", undefined, []],
  ["move to a project that doesn't exist", "move", "p1", "gone", []],

  ["convert to a parent task (no new parent)", "setParent", "p1", undefined, ALL],
  ["convert to a subtask in the same project", "setParent", "p1", "p1", ALL],
  ["convert to a subtask of a task in another project", "setParent", "p1", "p3", []],
  ["convert in a project mgoff was taken off", "setParent", "p2", "p2", ["owner", "manager", "member"]],

  ["delete to Trash in a shared project (F24: guests too)", "delete", "p1", undefined, ALL],
  ["delete in a project mgoff was taken off", "delete", "p2", undefined, ["owner", "manager", "member"]],
  ["delete in an unshared project", "delete", "p3", undefined, STAFF_NOT_GUEST],
];

describe("SEC-1: task actions × personas", () => {
  for (const [label, action, project, to, allowed] of ROWS) {
    it.each(PERSONAS.map((p) => [p, allowed.includes(p)] as const))(`${label}: %s → %s`, (persona, expected) => {
      expect(canTask(actorOf(persona), action, project, data, to)).toBe(expected);
    });
  }

  it("covers every action", () => {
    const actions: TaskAction[] = ["view", "create", "edit", "move", "setParent", "delete"];
    expect(new Set(ROWS.map((r) => r[1]))).toEqual(new Set(actions));
  });
});

describe("SEC-1: who can be a task's assignee or manager (TM:885-915)", () => {
  const roles: Record<string, Role> = { owner: "owner", manager: "manager", member: "member", guest: "guest", mgoff: "manager" };
  it.each([
    ["owner", "p3", true],
    ["member", "p4", true],
    ["guest", "p1", true],
    ["guest", "p3", false],
    ["mgoff", "p2", false],
    ["mgoff", "p1", true],
    ["removed", "p1", false],
    ["owner", "gone", false],
  ] as const)("%s on %s → %s", (who, project, expected) => {
    expect(isProjectMember(roles[who], who, project, data)).toBe(expected);
  });
});

// Comment rows (security.md §5, F4): read, write, reply and like follow the
// task's project; edit is the author's only; delete is the author's, or an
// owner's or manager's who can open the project. `author` is the comment's
// author_id ("" = the account is gone). DB side: tests/db/comments.test.ts.
type CommentRow = [label: string, action: CommentAction, project: string, author: string, allowed: Persona[]];
const COMMENT_ROWS: CommentRow[] = [
  ["read comments in a shared project", "view", "p1", "owner", ALL],
  ["read comments in a project mgoff was taken off", "view", "p2", "owner", ["owner", "manager", "member"]],
  ["read comments in an unshared project", "view", "p3", "owner", STAFF_NOT_GUEST],
  ["write or reply in a shared project", "create", "p1", "", ALL],
  ["write in a project mgoff was taken off", "create", "p2", "", ["owner", "manager", "member"]],
  ["write in an unshared project", "create", "p4", "", STAFF_NOT_GUEST],
  ["like in a shared project", "like", "p1", "member", ALL],
  ["like in an unshared project", "like", "p3", "member", STAFF_NOT_GUEST],
  ["edit the guest's own comment", "edit", "p1", "guest", ["guest"]],
  ["edit the member's comment", "edit", "p3", "member", ["member"]],
  ["edit the owner's comment", "edit", "p1", "owner", ["owner"]],
  ["edit a comment whose author is gone", "edit", "p1", "", []],
  ["edit your own comment in a project you were taken off", "edit", "p2", "mgoff", []],
  ["delete the guest's own comment", "delete", "p1", "guest", ["owner", "manager", "guest", "mgoff"]],
  ["delete the member's comment", "delete", "p3", "member", ["owner", "manager", "member", "mgoff"]],
  ["delete a comment whose author is gone", "delete", "p1", "", ["owner", "manager", "mgoff"]],
  ["delete in a project mgoff was taken off", "delete", "p2", "member", ["owner", "manager", "member"]],
  ["delete in a project that doesn't exist", "delete", "gone", "owner", []],
];

describe("SEC-1: comment actions × personas", () => {
  for (const [label, action, project, author, allowed] of COMMENT_ROWS) {
    it.each(PERSONAS.map((p) => [p, allowed.includes(p)] as const))(`${label}: %s → %s`, (persona, expected) => {
      expect(canComment(actorOf(persona), action, project, data, author)).toBe(expected);
    });
  }
  it("covers every action", () => {
    const actions: CommentAction[] = ["view", "create", "edit", "delete", "like"];
    expect(new Set(COMMENT_ROWS.map((r) => r[1]))).toEqual(new Set(actions));
  });
});

describe("SEC-18: who may be notified about a task (F10, §6.7)", () => {
  const roles: Record<string, Role> = { owner: "owner", manager: "manager", member: "member", guest: "guest", mgoff: "manager" };
  it.each([
    ["guest", "p1", true],
    ["guest", "p3", false],
    ["mgoff", "p2", false],
    ["member", "p4", true],
    ["removed", "p1", false],
  ] as const)("%s about a task in %s → %s", (who, project, expected) => {
    expect(notificationRecipient(roles[who], who, project, data)).toBe(expected);
  });
});

// AI run rows (security.md §5, docs/ai-workflow-implementation-plan.md §6.3):
// state and result for whoever can open the project, the rest not for guests.
describe("SEC-1: AI run actions × personas", () => {
  const STAFF_ON_P2: Persona[] = ["owner", "manager", "member"];
  const rows = (["events", "start", "cancel", "decide"] as const).flatMap((action) => [
    [action, "p1", STAFF_NOT_GUEST],
    [action, "p2", STAFF_ON_P2],
    [action, "gone", []],
  ] as const);
  const all = [["view", "p1", ALL], ["view", "p2", STAFF_ON_P2], ["view", "p3", STAFF_NOT_GUEST], ["view", "gone", []], ...rows] as const;
  for (const [action, project, allowed] of all) {
    it.each(PERSONAS.map((p) => [p, (allowed as readonly Persona[]).includes(p)] as const))(`${action} in ${project}: %s → %s`, (persona, expected) => {
      expect(canRun(actorOf(persona), action, project, data)).toBe(expected);
    });
  }
});
