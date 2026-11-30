// Selector parity (implementation-plan §5.4): for each view, a new-app
// selector's output on the seed equals the prototype's renderVals() field.
// Phase 1 proves the runner end to end on one trivial field; Phase 5 onward
// adds a case per field it ports.
import { selectCompanyName } from "../../lib/selectors/shell.ts";
import type { Rows } from "../../db/seed/mapping.ts";

export type SelectorCase = {
  /** The prototype page renderVals() runs for (`state.page`). */
  view: string;
  /** Seed persona uid. */
  uid: string;
  /** renderVals() field name. */
  field: string;
  /** The new-app selector on the same data (DB rows for now; the client store from Phase 2). */
  select: (rows: Rows, uid: string) => unknown;
};

export const SELECTOR_CASES: SelectorCase[] = [
  {
    view: "dashboard",
    uid: "demo-omar",
    field: "coName",
    select: (rows) => selectCompanyName(rows.workspaces[0] as { settings: { company?: string } }),
  },
];
