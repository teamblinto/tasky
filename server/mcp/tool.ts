// What every MCP tool is made of (docs/mcp.md): its definition, and the
// connection it runs on. Tools never touch the database's rows to change
// them: `Workspace.mutate` runs the app's own mutations (server/mutations.ts)
// as the connected person, with the same schemas and the same policy, so a
// tool can't do anything the person couldn't do in the app. What they read
// comes from the same scoped snapshot the app starts from.
import type { ToolAnnotations } from "@modelcontextprotocol/server";
import { and, asc, eq, isNull } from "drizzle-orm";
import { z } from "zod";
import { getDb } from "../../db/client.ts";
import * as schema from "../../db/schema.ts";
import { createId } from "../../lib/ids.ts";
import { appOrigin, executeMutation, type MutationDef, type Tx } from "../mutation.ts";
import { MUTATIONS } from "../mutations.ts";
import { HttpError, membershipFor, type MemberCtx, type Role } from "../policy.ts";
import { buildSnapshot, type Snapshot } from "../snapshot.ts";
import { todayIn } from "../tasks.ts";

/** A failure the AI app can read and act on. */
export class ToolError extends Error {}

/** Content a tool returns as it is, instead of JSON. */
export class RawContent {
  readonly content: ({ type: "text"; text: string } | { type: "image"; data: string; mimeType: string })[];
  constructor(content: RawContent["content"]) {
    this.content = content;
  }
}

/** What a tool does: reads; changes something that can be changed back; or removes something or someone's access. */
export type ToolKind = "read" | "write" | "danger";

export type ToolDef = {
  name: string;
  title: string;
  description: string;
  kind: ToolKind;
  input: z.ZodObject;
  /** Also sent as structured content (search and fetch, which ChatGPT reads that way). */
  structured?: boolean;
  run: (session: McpSession, args: never) => Promise<unknown>;
};

export const annotationsOf = (tool: ToolDef): ToolAnnotations => ({
  title: tool.title,
  readOnlyHint: tool.kind === "read",
  destructiveHint: tool.kind === "danger",
  openWorldHint: false,
});

/** A tool. Unknown arguments are refused, as in the app's own mutations. */
export function tool<S extends z.ZodRawShape>(def: Omit<ToolDef, "input" | "run"> & { input: S; run: (session: McpSession, args: z.infer<z.ZodObject<S>>) => Promise<unknown> }): ToolDef {
  return { ...def, input: z.object(def.input).strict() as z.ZodObject, run: def.run as ToolDef["run"] };
}

/** The argument every workspace tool takes. */
export const workspaceArg = z
  .string()
  .max(64)
  .optional()
  .describe("The workspace's slug (list_workspaces). Can be left out when the person belongs to only one.");

/** A tool inside one workspace: the membership is read again for this call. */
export function wsTool<S extends z.ZodRawShape>(def: Omit<ToolDef, "input" | "run"> & { input: S; run: (ws: Workspace, args: z.infer<z.ZodObject<S>>) => Promise<unknown> }): ToolDef {
  const { run, input, ...rest } = def;
  return {
    ...rest,
    input: z.object({ workspace: workspaceArg, ...input }).strict() as z.ZodObject,
    run: (async (session: McpSession, { workspace, ...args }: { workspace?: string }) => run(await session.workspace(workspace), args as z.infer<z.ZodObject<S>>)) as ToolDef["run"],
  };
}

export type McpUser = { id: string; email: string; name: string; image: string | null };

/** One tool call by one connected app, as the person who connected it. */
export class McpSession {
  readonly user: McpUser;
  readonly clientId: string;
  readonly tool: string;
  constructor(user: McpUser, clientId: string, tool: string) {
    this.user = user;
    this.clientId = clientId;
    this.tool = tool;
  }

  /** The person's active workspaces. */
  workspaces(): Promise<{ slug: string; name: string; role: Role }[]> {
    return getDb()
      .select({ slug: schema.workspaces.slug, name: schema.workspaces.name, role: schema.memberships.role })
      .from(schema.memberships)
      .innerJoin(schema.workspaces, eq(schema.workspaces.id, schema.memberships.workspaceId))
      .where(and(eq(schema.memberships.userId, this.user.id), eq(schema.memberships.status, "active"), isNull(schema.workspaces.deletedAt)))
      .orderBy(asc(schema.workspaces.createdAt));
  }

  async workspace(slug?: string): Promise<Workspace> {
    let wanted = slug;
    if (!wanted) {
      const mine = await this.workspaces();
      if (!mine.length) throw new ToolError("This person isn't in any workspace.");
      if (mine.length > 1) throw new ToolError(`Say which workspace: ${mine.map((w) => w.slug).join(", ")}.`);
      wanted = mine[0].slug;
    }
    const ctx = await membershipFor(this.user.id, wanted);
    if (!ctx) throw new ToolError("No such workspace, or this person isn't in it. list_workspaces shows the ones they can use.");
    return new Workspace(this, { ...ctx, via: "mcp" });
  }

  /** One audit row per change an app makes: which tool and app, never the content. */
  audit(workspaceId: string, targetType: string, targetId: string) {
    return async (tx: Tx) => {
      await tx.insert(schema.auditLog).values({ id: createId(), workspaceId, actorId: this.user.id, via: "mcp", action: `mcp.${this.tool}`, targetType, targetId, details: { clientId: this.clientId } });
    };
  }
}

const targetOf = (body: Record<string, unknown>): string => {
  const id = body.id ?? body.taskId ?? body.placeId ?? body.targetId ?? body.batchId;
  return typeof id === "string" ? id : "";
};

/** One workspace, for one tool call. */
export class Workspace {
  readonly session: McpSession;
  readonly ctx: MemberCtx;
  private loaded: Promise<Snapshot> | null = null;
  constructor(session: McpSession, ctx: MemberCtx) {
    this.session = session;
    this.ctx = ctx;
  }

  /** Everything this person can see here (server/snapshot.ts). */
  snapshot(): Promise<Snapshot> {
    return (this.loaded ??= buildSnapshot(this.ctx));
  }

  /** Runs one of the app's mutations as this person. */
  mutate(name: string, body: Record<string, unknown>): Promise<unknown> {
    const def = MUTATIONS[name];
    if (!def || def.scope !== "workspace") throw new Error(`no workspace mutation ${name}`);
    return this.run(def, body);
  }

  async run(def: MutationDef, body: Record<string, unknown>): Promise<unknown> {
    const { user } = this.session;
    // No request headers go along: nothing in a mutation may read a session from an app's request.
    const result = await executeMutation(def, { user, member: this.ctx, headers: new Headers() }, body, this.session.audit(this.ctx.workspaceId, def.name, targetOf(body)));
    this.loaded = null;
    return result;
  }

  /** The workspace's own date and time now. */
  async now(): Promise<{ timeZone: string; date: string; time: string }> {
    const [ws] = await getDb().select({ timezone: schema.workspaces.timezone }).from(schema.workspaces).where(eq(schema.workspaces.id, this.ctx.workspaceId));
    const at = new Date();
    return { timeZone: ws.timezone, date: todayIn(ws.timezone, at), time: timeIn(ws.timezone, at) };
  }

  url(path: string): string {
    return `${appOrigin()}/${this.ctx.slug}${path}`;
  }
}

/** When `date` starts in `timeZone`. */
export function dayStart(date: string, timeZone: string): Date {
  const utc = Date.parse(`${date}T00:00:00Z`);
  // The zone's clock read as if it were UTC, minus the real time: its offset then.
  const offset = (at: number) => {
    const day = new Date(at);
    return Date.parse(`${todayIn(timeZone, day)}T${timeIn(timeZone, day)}:00Z`) - Math.floor(at / 60_000) * 60_000;
  };
  // Twice: the offset at UTC midnight may not be the one at local midnight (a clock change).
  return new Date(utc - offset(utc - offset(utc)));
}

/** "HH:MM" on the clock in `timeZone`. */
export const timeIn = (timeZone: string, at: Date) => new Intl.DateTimeFormat("en-GB", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);

const MESSAGES: Record<string, string> = {
  forbidden: "This person isn't allowed to do that.",
  reauth_required: "That needs a fresh sign-in in Tasky itself.",
  not_found: "Not found, or this person can't see it.",
  invalid: "Tasky didn't accept those values.",
  empty: "There is nothing in it.",
  conflict: "That isn't possible in the current state. Read it again and retry.",
  id_conflict: "That clashed with something else. Try again.",
  too_deep: "Subtasks can't be nested that deep in this workspace, or a task would end up inside itself.",
  too_large: "That is too large.",
  type_not_allowed: "That file type isn't allowed. Images, PDF, Office and zip files and plain text are.",
  name_taken: "That name is already used.",
  slug_taken: "That workspace address is already used.",
  already_listed: "That person is already in the workspace.",
  no_timer: "No timer is running.",
  timer_running: "A timer is running on another task. Stop it first, or pass replace to discard its time.",
  not_blocked: "Only a blocked task has a reason.",
  orphaned: "Its project was deleted, so it can't be restored.",
  expired: "It is too late to undo that.",
  storage_unavailable: "File storage isn't available right now.",
  upload_failed: "The file could not be stored. Try again.",
  rate_limited: "Too many requests. Wait a minute.",
  workflow_on: "This project's workflow is on, so it needs its own status list. Turn the workflow off first.",
  runner_off: "The AI runner isn't set up on this server, so a stage can't be set to AI.",
};

/** What the AI app is told about a failure, or null for an unexpected one (never its details). */
export function failureText(error: unknown): string | null {
  if (error instanceof ToolError) return error.message;
  if (error instanceof HttpError) return `${MESSAGES[error.code] ?? "Tasky refused that."} (${error.code})`;
  return null;
}
