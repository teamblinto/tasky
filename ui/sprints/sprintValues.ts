// The Sprints page's values (`v.asp`, prototype allSprintsVals): the
// selector's data (lib/selectors/sprints.ts) plus the actions, each a store
// mutation (lib/sprintMutations.ts). Owners and managers create, edit,
// start, complete and delete; anyone moves tasks they can edit.
import type { Mutation } from "@/lib/store";
import type { Snapshot } from "@/server/snapshot";
import { createId } from "@/lib/ids";
import { canSetLeave, sprintMutation } from "@/lib/sprintMutations";
import { selectSprints, type Outcome, type SprintRow, type SprintsData, type SprintStats, type SprintTaskRow } from "@/lib/selectors/sprints";
import type { SprintDraft } from "@/lib/sprints";

type Open<T> = T & { open?: () => void };
export type OpenTaskRow = SprintTaskRow & { open: () => void };
export type SprintRowV = Omit<SprintRow, "tasks" | "outOfSprint" | "stats"> & {
  tasks: OpenTaskRow[];
  outOfSprint: OpenTaskRow[];
  stats: Omit<SprintStats, "outcomes"> & { outcomes: Open<Omit<Outcome, "steps"> & { steps: Open<Outcome["steps"][number]>[] }>[] | null };
};

export type SprintVals =
  | { show: false }
  | (Omit<SprintsData, "sprints" | "open" | "completed" | "backlog"> & {
      show: true;
      sprints: SprintRowV[];
      open: SprintRowV[];
      completed: SprintRowV[];
      backlog: OpenTaskRow[];
      /** The new sprint's id, or false when it can't be saved. */
      create: (draft: SprintDraft) => string | false;
      update: (id: string, draft: SprintDraft) => boolean;
      remove: (id: string) => void;
      start: (id: string) => void;
      /** `moveTo`: a planned sprint's id, "" for the backlog, or "new". */
      complete: (id: string, moveTo: string) => void;
      moveTasks: (ids: string[], sprintId: string) => void;
      /** Marks `days` as `uid`'s leave, or not (their own, or anyone's for owners and managers). */
      setLeave: (uid: string, days: string[], leave: boolean) => void;
    });

export type SprintDeps = { mutate: (m: Mutation<Snapshot>) => void; openTask: (id: string) => void; today: string };

export function sprintValues(server: Snapshot, page: string, deps: SprintDeps): SprintVals {
  if (page !== "sprints") return { show: false };
  const data = selectSprints(server, deps.today);
  const withOpen = <T extends { id: string; gone?: boolean }>(r: T): T & { open?: () => void } => (r.gone ? r : { ...r, open: () => deps.openTask(r.id) });
  const rowOpen = (r: SprintTaskRow): OpenTaskRow => ({ ...r, open: () => deps.openTask(r.id) });
  const sprints: SprintRowV[] = data.sprints.map((s) => ({
    ...s,
    tasks: s.tasks.map(rowOpen),
    outOfSprint: s.outOfSprint.map(rowOpen),
    stats: { ...s.stats, outcomes: s.stats.outcomes && s.stats.outcomes.map((o) => ({ ...withOpen(o), steps: o.steps.map(withOpen) })) },
  }));
  const valid = (draft: SprintDraft) => data.canManage && !data.draftError(draft);
  const run = (m: Mutation<Snapshot>) => deps.mutate(m);
  return {
    ...data,
    show: true,
    sprints,
    open: sprints.filter((s) => !s.isDone),
    completed: sprints.filter((s) => s.isDone),
    backlog: data.backlog.map(rowOpen),
    create: (draft) => {
      if (!valid(draft)) return false;
      const id = createId();
      run(sprintMutation("sprint.create", { id, name: draft.name, goal: draft.goal ?? "", start: draft.start, end: draft.end, excludedDays: draft.excludedDays ?? [] }));
      return id;
    },
    update: (id, draft) => {
      if (!valid(draft) || !data.sprints.some((s) => s.id === id)) return false;
      run(sprintMutation("sprint.update", { id, name: draft.name, goal: draft.goal, start: draft.start, end: draft.end, excludedDays: draft.excludedDays }));
      return true;
    },
    remove: (id) => data.canManage && run(sprintMutation("sprint.delete", { id })),
    start: (id) => data.canManage && run(sprintMutation("sprint.start", { id })),
    complete: (id, moveTo) => data.canManage && run(sprintMutation("sprint.complete", { id, moveTo, newId: createId() })),
    moveTasks: (ids, sprintId) => ids.length > 0 && run(sprintMutation("sprint.moveTasks", { ids, sprintId })),
    setLeave: (uid, days, leave) => days.length > 0 && canSetLeave(server.membership.role, server.me.id, uid) && run(sprintMutation("leave.set", { userId: uid, days, leave })),
  };
}
