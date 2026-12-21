// How list_tasks sorts.
import { PRIORITIES, type Task } from "../../lib/tasks.ts";

const rank = (t: Task) => (PRIORITIES as readonly string[]).indexOf(t.priority);
/** Tasks with a date first, the earliest first. */
const byDue = (a: Task, b: Task) => (a.due || "9999").localeCompare(b.due || "9999");

export const TASK_ORDER: Record<"due" | "priority" | "name", (a: Task, b: Task) => number> = {
  due: byDue,
  priority: (a, b) => rank(a) - rank(b) || byDue(a, b),
  name: (a, b) => a.name.localeCompare(b.name),
};
