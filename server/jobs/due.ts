// The `due-reminders` job: Settings → Notifications → "Due date reminders".
// Each morning (workspace time) the assignee of every open task due today is
// reminded, and once more the day after it was missed. The dedupe key makes a
// second run, or a second process, add nothing. A date moved to later in the
// day gets no reminder: changing it already told the assignee.
import { and, eq, inArray, isNull, ne } from "drizzle-orm";
import { getDb } from "../../db/client.ts";
import * as schema from "../../db/schema.ts";
import { formatDate } from "../../lib/dateFormat.ts";
import { publish, type Routed } from "../events.ts";
import { notifier } from "../notify.ts";
import { loadAccessData } from "../policy.ts";

export async function runDueReminders(workspaceId: string, today: string): Promise<{ reminded: number }> {
  const yesterday = new Date(Date.parse(`${today}T00:00:00Z`) - 86_400_000).toISOString().slice(0, 10);
  const events: Routed[] = [];
  const t = schema.tasks;
  let reminded = 0;
  await getDb().transaction(async (tx) => {
    const rows = await tx
      .select({ id: t.id, projectId: t.projectId, assignee: t.assigneeId, due: t.due })
      .from(t)
      .where(and(eq(t.workspaceId, workspaceId), isNull(t.deletedAt), ne(t.status, "done"), inArray(t.due, [today, yesterday])));
    if (!rows.length) return;
    const notify = await notifier(tx, { workspaceId, userId: "" }, await loadAccessData(workspaceId, tx), (event, to) => void events.push({ event, to }));
    for (const r of rows) {
      const parts = { reminder: "1", pre: r.due === today ? "due today, " : "overdue, it was due ", hl: formatDate(r.due, null), hlDate: r.due!, post: "" };
      if (r.assignee && (await notify({ to: r.assignee, kind: "due", taskId: r.id, projectId: r.projectId, text: "", parts, dedupeKey: `due:${r.id}:${r.due}:${today}` }))) reminded++;
    }
  });
  if (events.length) publish(workspaceId, events, null);
  return { reminded };
}
