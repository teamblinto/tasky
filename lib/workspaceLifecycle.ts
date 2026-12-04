// Deleting, restoring and handing over a workspace (Settings → General →
// Danger zone; Settings → Team and roles → Transfer ownership). The input
// schemas (checked again on the server, server/workspaces.ts) and the pure
// rules both sides share.
import { z } from "zod";

/** A deleted workspace can be restored by its owner for this many days, then it is purged with everything in it. */
export const WORKSPACE_RESTORE_DAYS = 30;
const DAY = 86_400_000;

/** When a workspace deleted at `deletedAt` is purged (and stops being restorable). */
export const purgeAt = (deletedAt: Date): Date => new Date(deletedAt.getTime() + WORKSPACE_RESTORE_DAYS * DAY);
/** Whether a workspace deleted at `deletedAt` can still be restored at `now`. */
export const restorable = (deletedAt: Date, now: Date): boolean => now.getTime() < purgeAt(deletedAt).getTime();

/** The typed confirmation must be the workspace's link name (its slug), ignoring case and surrounding spaces. */
export const confirmMatches = (typed: string, slug: string): boolean => typed.trim().toLowerCase() === slug.toLowerCase();

/**
 * Who can take over a workspace: an active member or manager who signed in
 * at least once (a user id), never a guest, an invite or the owner.
 */
export const canBecomeOwner = (target: { role: string; status: string; userId: string | null }): boolean =>
  !!target.userId && target.status === "active" && (target.role === "manager" || target.role === "member");

/** The role the previous owner keeps after a transfer: manager, so they still run the workspace day to day. */
export const FORMER_OWNER_ROLE = "manager" as const;

const confirm = z.string().max(100);
export const WORKSPACE_SCHEMAS = {
  /** Danger zone → Delete workspace: the owner types the workspace's link name. */
  "workspace.delete": z.object({ confirm }).strict(),
  /** Restore a deleted workspace (account scope: its members can't open it while it is deleted). */
  "workspace.restore": z.object({ id: z.string().min(1).max(64) }).strict(),
  /** Team and roles → Transfer ownership: to this member's email, confirmed with the link name. */
  "workspace.transferOwnership": z.object({ email: z.string().trim().toLowerCase().min(3).max(254), confirm }).strict(),
} as const;
