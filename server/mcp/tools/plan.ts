// Time, the timer, sprints and days off.
import { z } from "zod";
import { createId } from "../../../lib/ids.ts";
import { MAX_EXCLUDED_DAYS, newSprintDraft, OUT_OF_SPRINT, endAfterWorkDays, sprintDraftError, workDaysOf } from "../../../lib/sprints.ts";
import { asTimer, entryDurationError, parseEntryDuration, timerElapsedMs, timerWorkMinutes } from "../../../lib/timeEntries.ts";
import { clockArg, dateArg, findPerson, findSprint, findTask, idArg, needUnit, personArg, sprintArg, taskArg } from "../find.ts";
import { timeIn, ToolError, wsTool, type ToolDef, type Workspace } from "../tool.ts";
import { entryView, sprintView, taskView } from "../views.ts";

const workedArg = z.string().max(40).describe('Time worked, without breaks: "1h 30m", "45m" or "1:30". At most 24h.');
const noteArg = z.string().max(5000);

function minutesOf(text: string): number {
  const wrong = entryDurationError(needUnit(text));
  const mins = parseEntryDuration(text);
  if (wrong || !mins) throw new ToolError(wrong || "Say how long it took, such as 1h 30m.");
  return mins;
}

const entryNow = async (ws: Workspace, id: string) => {
  const s = await ws.snapshot();
  const e = s.time.entries[id];
  return e ? entryView(s, e) : { id };
};
const sprintNow = async (ws: Workspace, id: string) => {
  const s = await ws.snapshot();
  const sp = s.sprints.find((x) => x.id === id);
  return sp ? sprintView(s, sp) : { id };
};
const excludedArg = z.array(dateArg).max(MAX_EXCLUDED_DAYS).describe("Days in it that don't count, such as holidays");
/** The app says why dates can't be saved; the server only refuses them. */
const checkDraft = (d: { name: string; start: string; end: string; excludedDays?: string[] }) => {
  const wrong = sprintDraftError(d);
  if (wrong) throw new ToolError(wrong);
};

export const PLAN_TOOLS: ToolDef[] = [
  wsTool({
    name: "log_time",
    title: "Log time",
    description: "Logs time the person worked on a task. Break time is added from the work schedule, as in the app.",
    kind: "write",
    input: { task_id: taskArg, worked: workedArg, date: dateArg.optional().describe("Default: today"), start_time: clockArg.optional(), note: noteArg.optional(), billable: z.boolean().optional().describe("Default: the workspace's setting") },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      const now = await ws.now();
      const id = createId();
      await ws.mutate("time.create", { id, taskId: a.task_id, date: a.date ?? now.date, time: a.start_time ?? now.time, workMins: minutesOf(a.worked), note: a.note ?? "", billable: a.billable ?? s.wsSettings.billableDefault });
      return entryNow(ws, id);
    },
  }),
  wsTool({
    name: "update_time_entry",
    title: "Update time entry",
    description: "Changes one of the person's own time entries. Fields left out stay as they are.",
    kind: "write",
    input: { entry_id: idArg, worked: workedArg.optional(), date: dateArg.optional(), start_time: clockArg.optional(), note: noteArg.optional(), billable: z.boolean().optional() },
    run: async (ws, a) => {
      const e = (await ws.snapshot()).time.entries[a.entry_id];
      if (!e) throw new ToolError("No such time entry that this person can see.");
      await ws.mutate("time.edit", {
        id: e.id,
        date: a.date ?? e.date,
        time: a.start_time ?? (e.time || "09:00"),
        workMins: a.worked === undefined ? Math.max(1, Math.round(e.workMins ?? e.mins)) : minutesOf(a.worked),
        note: a.note ?? e.note,
        billable: a.billable ?? e.billable,
      });
      return entryNow(ws, e.id);
    },
  }),
  wsTool({
    name: "delete_time_entry",
    title: "Delete time entry",
    description: "Deletes one of the person's own time entries. The answer has an undo_id for undo_delete.",
    kind: "danger",
    input: { entry_id: idArg },
    run: async (ws, a) => {
      const r = (await ws.mutate("time.delete", { id: a.entry_id })) as { batch?: string };
      return { ok: true, undo_id: r.batch };
    },
  }),
  wsTool({
    name: "start_timer",
    title: "Start timer",
    description: "Starts the person's timer on a task. With `replace`, a timer running on another task is dropped and its time lost: use stop_timer first to keep it.",
    kind: "write",
    input: { task_id: taskArg, replace: z.boolean().optional() },
    run: async (ws, a) => {
      findTask(await ws.snapshot(), a.task_id);
      await ws.mutate("timer.start", { taskId: a.task_id, ...(a.replace ? { replace: true } : {}) });
      return { ok: true };
    },
  }),
  wsTool({
    name: "stop_timer",
    title: "Stop timer and log time",
    description: "Stops the person's timer and logs its time on the task. `worked` corrects the time.",
    kind: "write",
    input: { worked: workedArg.optional(), note: noteArg.optional(), billable: z.boolean().optional() },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      const t = asTimer(s.membership.timer);
      if (!t) throw new ToolError("No timer is running.");
      const mins = a.worked === undefined ? timerWorkMinutes(t) : minutesOf(a.worked);
      if (mins > 1440) throw new ToolError("The timer ran for more than 24 hours. Say how long the work took in `worked`.");
      const { timeZone, date } = await ws.now();
      const id = createId();
      await ws.mutate("timer.log", { id, date, time: timeIn(timeZone, new Date(Date.now() - timerElapsedMs(t))), workMins: mins, note: a.note ?? "", billable: a.billable ?? s.wsSettings.billableDefault });
      return entryNow(ws, id);
    },
  }),
  wsTool({
    name: "pause_timer",
    title: "Pause or resume timer",
    description: "Pauses the person's timer, or resumes it with paused: false.",
    kind: "write",
    input: { paused: z.boolean() },
    run: async (ws, a) => {
      await ws.mutate(a.paused ? "timer.pause" : "timer.resume", {});
      return { ok: true };
    },
  }),
  wsTool({
    name: "discard_timer",
    title: "Discard timer",
    description: "Drops the person's timer without logging its time.",
    kind: "danger",
    input: {},
    run: async (ws) => {
      await ws.mutate("timer.discard", {});
      return { ok: true };
    },
  }),
  wsTool({
    name: "create_sprint",
    title: "Create sprint",
    description: "Plans a sprint (owners and managers). Left out: the next name, starting after the last open sprint, for the workspace's usual length.",
    kind: "write",
    input: { name: z.string().trim().min(1).max(80).optional(), goal: z.string().max(2000).optional(), start: dateArg.optional(), end: dateArg.optional(), excluded_days: excludedArg.optional() },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      const d = newSprintDraft(s.sprints, s.wsSettings, (await ws.now()).date);
      const start = a.start ?? d.start;
      const draft = { name: a.name ?? d.name, start, end: a.end ?? endAfterWorkDays(start, d.days, workDaysOf(s.wsSettings), a.excluded_days), ...(a.excluded_days ? { excludedDays: a.excluded_days } : {}) };
      checkDraft(draft);
      const id = createId();
      await ws.mutate("sprint.create", { id, goal: a.goal ?? "", ...draft });
      return sprintNow(ws, id);
    },
  }),
  wsTool({
    name: "update_sprint",
    title: "Update sprint",
    description: "Changes a sprint's name, goal, dates or excluded days (owners and managers).",
    kind: "write",
    input: { sprint: sprintArg, name: z.string().trim().min(1).max(80).optional(), goal: z.string().max(2000).optional(), start: dateArg.optional(), end: dateArg.optional(), excluded_days: excludedArg.optional() },
    run: async (ws, a) => {
      const sp = findSprint(await ws.snapshot(), a.sprint);
      const draft = { name: a.name ?? sp.name, start: a.start ?? sp.start, end: a.end ?? sp.end, ...(a.excluded_days ? { excludedDays: a.excluded_days } : {}) };
      checkDraft(draft);
      await ws.mutate("sprint.update", { id: sp.id, ...draft, ...(a.goal !== undefined ? { goal: a.goal } : {}) });
      return sprintNow(ws, sp.id);
    },
  }),
  wsTool({
    name: "start_sprint",
    title: "Start sprint",
    description: "Makes a planned sprint the active one (owners and managers). Only one sprint is active at a time.",
    kind: "write",
    input: { sprint: sprintArg },
    run: async (ws, a) => {
      const { id } = findSprint(await ws.snapshot(), a.sprint);
      await ws.mutate("sprint.start", { id });
      return sprintNow(ws, id);
    },
  }),
  wsTool({
    name: "complete_sprint",
    title: "Complete sprint",
    description: "Completes the active sprint (owners and managers). This can't be undone. Its unfinished tasks go to the backlog, to a new sprint, or to a planned one.",
    kind: "danger",
    input: { move_unfinished_to: z.string().min(1).max(200).describe('"backlog", "new", or a planned sprint\'s id or name') },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      const active = findSprint(s, "active");
      let moveTo = a.move_unfinished_to === "backlog" ? "" : a.move_unfinished_to;
      if (moveTo && moveTo !== "new") {
        const to = findSprint(s, moveTo);
        if (to.status !== "planned") throw new ToolError("Unfinished tasks can only go to a planned sprint.");
        moveTo = to.id;
      }
      await ws.mutate("sprint.complete", { id: active.id, moveTo, newId: createId() });
      return sprintNow(ws, active.id);
    },
  }),
  wsTool({
    name: "delete_sprint",
    title: "Delete sprint",
    description: "Deletes a sprint (owners and managers). Its tasks stay, without a sprint. This can't be undone.",
    kind: "danger",
    input: { sprint: sprintArg },
    run: async (ws, a) => {
      await ws.mutate("sprint.delete", { id: findSprint(await ws.snapshot(), a.sprint).id });
      return { ok: true };
    },
  }),
  wsTool({
    name: "move_tasks_to_sprint",
    title: "Move tasks to sprint",
    description: "Puts tasks in an open sprint, or takes them out with \"backlog\".",
    kind: "write",
    input: { task_ids: z.array(idArg).min(1).max(500), sprint: z.string().min(1).max(200).describe('A sprint\'s id or name, "active", or "backlog"') },
    run: async (ws, a) => {
      const s = await ws.snapshot();
      for (const id of a.task_ids) findTask(s, id);
      await ws.mutate("sprint.moveTasks", { ids: a.task_ids, sprintId: a.sprint === "backlog" ? "" : findSprint(s, a.sprint).id });
      const after = await ws.snapshot();
      return { tasks: a.task_ids.map((id) => after.tasks[id]).filter(Boolean).slice(0, 50).map((t) => ({ id: t.id, name: t.name, sprint: taskView(ws, after, t).sprint ?? null })) };
    },
  }),
  wsTool({
    name: "mark_outside_sprint",
    title: "Mark as outside the sprint",
    description: "Marks a task as unplanned work done during the active sprint, or puts it in the active sprint with outside: false.",
    kind: "write",
    input: { task_id: taskArg, outside: z.boolean() },
    run: async (ws, a) => {
      const active = findSprint(await ws.snapshot(), "active");
      await ws.mutate("task.setSprint", { id: a.task_id, sprint: a.outside ? OUT_OF_SPRINT : active.id });
      return { ok: true };
    },
  }),
  wsTool({
    name: "set_days_off",
    title: "Set days off",
    description: "Marks days off for the person, or for someone else (owners and managers), or takes them back with off: false.",
    kind: "write",
    input: { person: personArg.optional(), days: z.array(dateArg).min(1).max(31), off: z.boolean() },
    run: async (ws, a) => {
      await ws.mutate("leave.set", { userId: findPerson(await ws.snapshot(), a.person ?? "me").id, days: a.days, leave: a.off });
      return { ok: true };
    },
  }),
];
