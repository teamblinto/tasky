// Screenshot masks (implementation-plan §5.2). Allowed only for:
//   - new UI (remote carets and presence),
//   - the profile control that replaces the demo AccountSwitcher,
//   - avatar images whose URLs differ.
// Every entry needs a reason. Empty in Phase 1.

export type Mask = {
  /** Capture id from captures.ts, or "*" for every capture. */
  capture: string;
  /** CSS selector masked in both apps. */
  selector: string;
  reason: "new-ui" | "profile-control" | "avatar-url";
  /** Why this mask is needed, with a pointer (design sign-off, owner decision…). */
  note: string;
};

export const MASKS: Mask[] = [];

export function masksFor(captureId: string): Mask[] {
  return MASKS.filter((m) => m.capture === captureId || m.capture === "*");
}
