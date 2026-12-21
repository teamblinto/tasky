// What the shell components receive: the view values (viewModel.ts) plus
// the actions WorkspaceApp wires up.
import type { Page } from "@/lib/routes";
import type { PlaceValues } from "@/ui/places/placeValues";
import type { TaskValues } from "@/ui/tasks/taskValues";
import type { DetailDeps } from "@/ui/tasks/detailValues";
import type { ShellValues } from "./viewModel";
import type { NoteVals } from "@/ui/notes/notesValues";
import type { SettingsVals } from "@/ui/settings/settingsValues";
import type { InboxVals } from "@/ui/inbox/inboxValues";
import type { SprintVals } from "@/ui/sprints/sprintValues";
import type { TimeVals } from "@/ui/time/timeValues";
import type { TimesheetVals } from "@/ui/time/timesheetValues";
import type { WorkloadVals } from "@/ui/time/workloadValues";
import type { WorkWeekVals } from "@/ui/time/workWeekValues";
import type { TeamVals } from "@/ui/time/teamValues";

export type MobileNav = { active: boolean; open: boolean; openNavigation: () => void; close: () => void };

export type SearchVals = {
  open: boolean;
  query: string;
  activeId: string | undefined;
  setQuery: (event: React.ChangeEvent<HTMLInputElement>) => void;
  focus: () => void;
  clear: (event: React.MouseEvent) => void;
  close: () => void;
  key: (event: React.KeyboardEvent<HTMLInputElement>) => void;
};

export type Shell = ShellValues & PlaceValues & TaskValues & TimeVals & {
  mobileNav: MobileNav;
  search: SearchVals;
  /** The Notes page's values (personal notes), and the open project's Notes tab's (Phase 8). */
  nb: NoteVals;
  pjn: NoteVals;
  /** Settings (Phase 9). */
  sg: SettingsVals;
  /** The Inbox (Phase 10). */
  ib: InboxVals;
  /** Sprints (Phase 12). */
  asp: SprintVals;
  /** Timesheet, Workload, the week picker and the Team page (Phase 11). */
  ts: TimesheetVals;
  wl: WorkloadVals;
  wp: WorkWeekVals;
  tp: TeamVals;
  /** Opens a page (through the unsaved-changes check). */
  go: (page: Page | "trash") => void;
  goSettings: (event: React.MouseEvent) => void;
  toggleSidebar: () => void;
  toggleFavSec: () => void;
  toggleWsSec: () => void;
  openCreate: () => void;
  openShortcuts: () => void;
  closeMenus: () => void;
  /** Settings → Notifications, where this device is set up. */
  goDevice: () => void;
  signOut: () => void;
  myWorkspaces: { list: { slug: string; name: string; current: boolean; logo: string; switchTo: () => void }[] };
  myEmail: string;
  roleLabel: string;
  /** The unsaved-changes prompt for editors with their own drafts (EstimateEditor). */
  unsaved: DetailDeps["unsaved"];
};
