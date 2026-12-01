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
  {
    capture: "create-workspace",
    selector: 'section[aria-label="Signed-in account"] img',
    reason: "avatar-url",
    note: "The signed-in account's photo: a demo SVG in the prototype, the Google photo in the new app (differences.md #3).",
  },
];

export function masksFor(captureId: string): Mask[] {
  return MASKS.filter((m) => m.capture === captureId || m.capture === "*");
}
