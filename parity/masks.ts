// Screenshot masks (implementation-plan §5.2). Allowed only for:
//   - new UI (remote carets and presence),
//   - the profile control that replaces the demo AccountSwitcher,
//   - avatar images whose URLs differ.
// Every entry needs a reason and a parity/differences.md entry.

export type Mask = {
  /** Capture id from captures.ts, or "*" for every capture. */
  capture: string;
  /** CSS selector masked in both apps. */
  selector: string;
  reason: "new-ui" | "profile-control" | "avatar-url";
  /** Why this mask is needed, with a pointer (design sign-off, owner decision…). */
  note: string;
};

export const MASKS: Mask[] = [
  // Phase 9: Settings → Profile's picture. The prototype shows the seed's
  // demo SVG with no upload; the new app adds the upload control (a camera
  // badge, as the logo's) over the person's picture. The row holding both.
  ...["settings-profile", "settings-savebar"].map(
    (capture): Mask => ({
      capture,
      selector: ".zt-settings-body > section:first-child > div:nth-child(2) > div:first-child > :first-child",
      reason: "new-ui",
      note: "Profile picture upload, new UI asked for by the Phase 9 brief (differences.md #44); the picture itself is an avatar URL (differences.md #3).",
    }),
  ),
  {
    capture: "*",
    // Remote carets and selections in shared documents; the prototype has no collaboration.
    selector: ".collaboration-carets__caret, .collaboration-carets__selection",
    reason: "new-ui",
    note: "O8 default: other people's carets in a shared note or description, new UI pending design sign-off (differences.md #36).",
  },
  {
    capture: "shell",
    // Prototype: the demo AccountSwitcher; new app: the profile control.
    selector: ".demo-account-switcher, [data-profile-control]",
    reason: "profile-control",
    note: "O16 default: a profile control with the WorkspaceSwitcher's menu styles and Sign out replaces the demo account switcher (differences.md #1).",
  },
  {
    capture: "shell",
    selector: ".zt-pav > span:first-child",
    reason: "avatar-url",
    note: "Seed avatars are /avatars/demo-*.svg in the prototype; the new app shows the Google photo URL (none in the seed) (differences.md #3).",
  },
  // Phase 3 captures that include the sidebar or header: the same two masks as "shell".
  ...["sidebar", "space-page", "project-page", "space-menu"].flatMap((capture): Mask[] => [
    {
      capture,
      selector: ".demo-account-switcher, [data-profile-control]",
      reason: "profile-control",
      note: "O16 default: the profile control replaces the demo account switcher (differences.md #1).",
    },
    {
      capture,
      selector: ".zt-pav > span:first-child",
      reason: "avatar-url",
      note: "Seed avatars are demo SVGs in the prototype; the new app shows the Google photo URL (differences.md #3).",
    },
  ]),
  // Phase 5 task screens: every avatar is a span whose inline background is
  // the person's photo URL (the same in both apps; the new app doesn't serve
  // the seed's demo SVGs).
  ...["my-tasks", "managed", "project-tasks", "dashboard", "filter-panel", "grouping", "date-picker", "create-dialog", "status-editor"].map(
    (capture): Mask => ({
      capture,
      selector: '[style*="/avatars/"]',
      reason: "avatar-url",
      note: "Assignee, manager and group avatars show the seed's demo SVGs in the prototype; the new app doesn't serve them (Google photos in production) (differences.md #3).",
    }),
  ),
  ...["task-detail", "task-detail-menu", "convert-dialog", "comment-editor", "image-lightbox"].flatMap((capture): Mask[] => [
    {
      capture,
      selector: '[style*="/avatars/"]',
      reason: "avatar-url",
      note: "Assignee, manager, subtask and comment avatars show the seed's demo SVGs in the prototype; the new app doesn't serve them (Google photos in production) (differences.md #3).",
    },
    {
      capture,
      selector: '[role="listbox"][aria-label="Mention a workspace member"] img',
      reason: "avatar-url",
      note: "The @mention list's photos: demo SVGs in the prototype, Google photos in the new app (differences.md #3).",
    },
  ]),
  // Phase 8: a project note's author avatar (cards and the editor).
  ...["project-notes", "note-dialog", "note-menu"].map(
    (capture): Mask => ({
      capture,
      selector: '[style*="/avatars/"]',
      reason: "avatar-url",
      note: "A project note's author avatar shows the seed's demo SVG in the prototype; the new app doesn't serve them (Google photos in production) (differences.md #3).",
    }),
  ),
  {
    capture: "share-dialog",
    // Each person's picture: the prototype's demo SVG <img>, the new app's initial (no Google photo in the seed).
    selector: '[aria-labelledby="project-share-title"] [role="checkbox"] > :first-child',
    reason: "avatar-url",
    note: "People's photos in the Share dialog: demo SVGs in the prototype, Google photos (none in the seed, so initials) in the new app (differences.md #3).",
  },
  // Phase 9 D: people's pictures on Team and roles, its Teams sub-tab and pickers, and Sprints' part-time list.
  // A guest gets no emails (security.md F2), so the new app colours a guest's initials by user id, not by
  // email as the prototype did (differences.md #49); the same masks cover that.
  ...["settings-team", "settings-member-menu"].map(
    (capture): Mask => ({
      capture,
      selector: ".zt-member-row > span:first-child > span:first-child",
      reason: "avatar-url",
      note: "Members' pictures: demo SVGs in the prototype, Google photos (none in the seed, so initials) in the new app (differences.md #3, #49).",
    }),
  ),
  ...["settings-team-teams", "settings-team-menu", "settings-team-pick"].map(
    (capture): Mask => ({
      capture,
      selector: '.zt-team-card span[class*="[width:28px]"][class*="[border-radius:50%]"]',
      reason: "avatar-url",
      note: "Team members' pictures: demo SVGs in the prototype, Google photos (none in the seed, so initials) in the new app (differences.md #3, #49).",
    }),
  ),
  {
    capture: "settings-team-pick",
    selector: '[role="dialog"][aria-label="Add people"] [role="option"] > span:nth-child(2)',
    reason: "avatar-url",
    note: "People's pictures in the Add people picker: demo SVGs in the prototype, Google photos (none in the seed, so initials) in the new app (differences.md #3, #49).",
  },
  {
    capture: "settings-sprints",
    selector: '.zt-settings-body span.rounded-full[aria-hidden="true"]',
    reason: "avatar-url",
    note: "Part-time people's pictures on Sprints: demo SVGs in the prototype, Google photos (none in the seed, so initials) in the new app (differences.md #3).",
  },
  {
    capture: "create-workspace",
    selector: 'section[aria-label="Signed-in account"] img',
    reason: "avatar-url",
    note: "The signed-in account's photo: a demo SVG in the prototype, the Google photo in the new app (differences.md #3).",
  },
  // Phase 14: the header (its avatar) and each task result's assignee picture.
  {
    capture: "search",
    selector: ".zt-pav > span:first-child, #global-search-results .zt-sres > [data-tip]",
    reason: "avatar-url",
    note: "The header avatar and task results' assignee pictures: demo SVGs in the prototype, Google photos (none in the seed, so initials) in the new app (differences.md #3).",
  },
];

export function masksFor(captureId: string): Mask[] {
  return MASKS.filter((m) => m.capture === captureId || m.capture === "*");
}
