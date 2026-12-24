// Every mutation the app accepts, by name. POST /api/w/:ws/m/:name runs the
// workspace ones, POST /api/m/:name the account ones; both go through
// runMutation (server/mutation.ts). tests/unit/mutations.test.ts fails if a
// schema isn't .strict() or a route bypasses this registry (SEC-4).
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import * as schema from "../db/schema.ts";
import { ID_PATTERN } from "../lib/ids.ts";
import { isValidWorkspaceSlug } from "../lib/routes.ts";
import { defineMutation, type MutationDef } from "./mutation.ts";
import { PLACE_MUTATIONS } from "./places.ts";
import { TASK_MUTATIONS } from "./tasks.ts";
import { TASK_DUPLICATE_MUTATIONS } from "./taskDuplicate.ts";
import { COMMENT_MUTATIONS } from "./comments.ts";
import { FILE_MUTATIONS } from "./files.ts";
import { NOTE_MUTATIONS } from "./notes.ts";
import { SETTINGS_MUTATIONS } from "./settings.ts";
import { MEMBER_MUTATIONS } from "./members.ts";
import { INBOX_MUTATIONS } from "./inbox.ts";
import { PUSH_MUTATIONS } from "./push.ts";
import { SPRINT_MUTATIONS } from "./sprints.ts";
import { TIME_MUTATIONS } from "./time.ts";
import { TRASH_MUTATIONS } from "./trash.ts";
import { TOKEN_MUTATIONS } from "./tokens.ts";
import { EXPORT_MUTATIONS } from "./exports.ts";
import { APP_MUTATIONS } from "./connectedApps.ts";
import { RUN_MUTATIONS } from "./runs.ts";
import { WORKFLOW_MUTATIONS } from "./workflow.ts";
import { WORKSPACE_MUTATIONS } from "./workspaces.ts";
import { HttpError } from "./policy.ts";

const isTimeZone = (tz: string) => {
  try {
    new Intl.DateTimeFormat("en", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
};

/** Opening a workspace: "/" returns to the one used last (WS:121-141). */
const workspaceVisit = defineMutation({
  name: "workspace.visit",
  scope: "workspace",
  schema: z.object({}).strict(),
  run: async ({ ctx, tx }) => {
    await tx
      .update(schema.memberships)
      .set({ lastSeenAt: sql`now()` })
      .where(and(eq(schema.memberships.workspaceId, ctx.workspaceId), eq(schema.memberships.userId, ctx.userId)));
  },
});

/** /create-workspace: approved creators only (security.md F22); the creator is its owner. */
const workspaceCreate = defineMutation({
  name: "workspace.create",
  scope: "account",
  schema: z
    .object({
      id: z.string().regex(ID_PATTERN),
      name: z.string().trim().min(2).max(50),
      slug: z.string().refine(isValidWorkspaceSlug),
      timezone: z.string().max(64).refine(isTimeZone),
    })
    .strict(),
  run: async ({ ctx, input, tx }) => {
    const [creator] = await tx
      .select({ email: schema.creatorAllowlist.email })
      .from(schema.creatorAllowlist)
      .where(sql`lower(${schema.creatorAllowlist.email}) = ${ctx.email.trim().toLowerCase()}`)
      .limit(1);
    if (!creator) throw new HttpError(403, "forbidden");
    const [taken] = await tx.select({ id: schema.workspaces.id }).from(schema.workspaces).where(eq(schema.workspaces.slug, input.slug)).limit(1);
    if (taken) throw new HttpError(409, "slug_taken");
    await tx.insert(schema.workspaces).values({ id: input.id, slug: input.slug, name: input.name, ownerId: ctx.userId, timezone: input.timezone, settings: { company: input.name } });
    await tx.insert(schema.memberships).values({
      workspaceId: input.id,
      email: ctx.email.trim().toLowerCase(),
      userId: ctx.userId,
      role: "owner",
      status: "active",
      lastSeenAt: sql`now()`,
    });
    return { slug: input.slug };
  },
});

export const MUTATIONS: Readonly<Record<string, MutationDef>> = Object.fromEntries(
  [workspaceVisit, workspaceCreate, ...PLACE_MUTATIONS, ...TASK_MUTATIONS, ...TASK_DUPLICATE_MUTATIONS, ...COMMENT_MUTATIONS, ...FILE_MUTATIONS, ...NOTE_MUTATIONS, ...SETTINGS_MUTATIONS, ...MEMBER_MUTATIONS, ...INBOX_MUTATIONS, ...PUSH_MUTATIONS, ...SPRINT_MUTATIONS, ...TIME_MUTATIONS, ...TRASH_MUTATIONS, ...TOKEN_MUTATIONS, ...EXPORT_MUTATIONS, ...WORKSPACE_MUTATIONS, ...APP_MUTATIONS, ...WORKFLOW_MUTATIONS, ...RUN_MUTATIONS].map((m) => [m.name, m as unknown as MutationDef]),
);
